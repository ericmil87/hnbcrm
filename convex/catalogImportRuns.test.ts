/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Role = "admin" | "manager" | "agent";

async function seed(t: TestConvex<typeof schema>, slug = "loja", catalog = true) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog } },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (role: Role) => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return userId;
    };
    return { organizationId, admin: await member("admin"), manager: await member("manager") };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });
const tick = () => vi.advanceTimersByTime(5);

async function setup() {
  const t = convexTest(schema, modules);
  const { organizationId, admin, manager } = await seed(t);
  const me = as(t, admin);
  const create = (product: Record<string, unknown>) => me.mutation(api.catalog.createProduct, { organizationId, product: product as never });
  await create({ code: "A1", name: "Base", brand: "Corviva", category: "Maquiagem", description: "Cobertura média", priceCents: 2970 });
  await create({ code: "B2", name: "Cera", priceCents: 1000, category: "Depilação" });
  await create({ code: "C3", name: "Esmalte", priceCents: 500 });
  const doc = (code: string) => t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).find((p) => p.code === code) ?? null);
  const all = () => t.run(async (ctx) => await ctx.db.query("catalogItems").collect());
  return { t, me, manager, organizationId, doc, all };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

async function runImport(c: Ctx, products: Array<Record<string, unknown>>, options: Record<string, unknown> | undefined, runId?: Id<"catalogImportRuns">) {
  return await c.me.mutation(api.catalog.importProducts, { organizationId: c.organizationId, products: products as never, dryRun: false, ...(options ? { options: options as never } : {}), ...(runId ? { runId } : {}) });
}

describe("importar: só alguns campos", () => {
  test("só preço e disponibilidade mudam; o resto do produto fica como estava", async () => {
    const c = await setup();
    const result = await runImport(
      c,
      [{ code: "A1", name: "Outro nome", brand: "Outra", category: "Cabelos", description: "Nova", priceCents: 3500, availability: "unavailable" }],
      { updateFields: ["price", "availability"] },
    );
    expect(result).toMatchObject({ updated: 1 });
    const a1 = await c.doc("A1");
    expect(a1).toMatchObject({ name: "Base", brand: "Corviva", category: "Maquiagem", description: "Cobertura média", priceCents: 3500, availability: "unavailable" });
  });

  test("a prévia mostra só o que mudaria com a restrição", async () => {
    const c = await setup();
    const result = await c.me.mutation(api.catalog.importProducts, {
      organizationId: c.organizationId,
      products: [{ code: "A1", name: "Outro nome", priceCents: 3000 }],
      dryRun: true,
      options: { updateFields: ["price"] },
    });
    expect(result.diff.fields).toEqual({ priceCents: 1 });
    expect((await c.doc("A1"))!.priceCents).toBe(2970);
  });

  test("apagar por célula vazia só vale para campo liberado", async () => {
    const c = await setup();
    await runImport(c, [{ code: "A1", name: "Base", priceCents: 2970, clear: ["brand", "category"] }], { updateFields: ["category"] });
    const a1 = await c.doc("A1");
    expect(a1!.category).toBeUndefined();
    expect(a1!.brand).toBe("Corviva");
  });

  test("nenhum campo liberado não muda produto nenhum", async () => {
    const c = await setup();
    const result = await runImport(c, [{ code: "A1", name: "X", priceCents: 1 }], { updateFields: [] });
    expect(result).toMatchObject({ updated: 0, unchanged: 1 });
  });

  test("campo desconhecido é recusado pelo servidor", async () => {
    const c = await setup();
    await expect(runImport(c, [{ code: "A1", name: "Base", priceCents: 1 }], { updateFields: ["senha"] })).rejects.toThrow();
  });
});

describe("importar: produtos novos", () => {
  test("escondidos: entram com visível desligado mesmo que a planilha diga sim", async () => {
    const c = await setup();
    const result = await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100, visible: true }], { creation: "hidden" });
    expect(result).toMatchObject({ created: 1, notCreated: 0 });
    expect(await c.doc("N1")).toMatchObject({ visible: false, priceCents: 100 });
  });

  test("como a planilha diz: o padrão antigo continua", async () => {
    const c = await setup();
    await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100, visible: true }, { code: "N2", name: "Novo 2", priceCents: 100 }], undefined);
    expect((await c.doc("N1"))!.visible).toBe(true);
    expect((await c.doc("N2"))!.visible).toBe(true);
  });

  test("não criar: conta o que ficou de fora e ainda atualiza os existentes", async () => {
    const c = await setup();
    const result = await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }, { code: "B2", name: "Cera", priceCents: 1200 }], { creation: "skip" });
    expect(result).toMatchObject({ created: 0, notCreated: 1, updated: 1 });
    expect(await c.doc("N1")).toBeNull();
    expect((await c.doc("B2"))!.priceCents).toBe(1200);
  });

  test("escondido não esconde o produto que já existe", async () => {
    const c = await setup();
    await runImport(c, [{ code: "A1", name: "Base", priceCents: 3000 }], { creation: "hidden" });
    expect((await c.doc("A1"))!.visible).toBe(true);
  });
});

describe("importar: alerta de reajuste", () => {
  test("separa reajustes acima do limite na prévia", async () => {
    const c = await setup();
    const result = await c.me.mutation(api.catalog.importProducts, {
      organizationId: c.organizationId,
      products: [
        { code: "A1", name: "Base", priceCents: 297000 },
        { code: "B2", name: "Cera", priceCents: 1100 },
      ],
      dryRun: true,
      options: { priceAlertPercent: 30 },
    });
    expect(result.diff.priceChangeCount).toBe(2);
    expect(result.diff.priceAlertCount).toBe(1);
    expect(result.diff.priceAlerts).toEqual([{ code: "A1", name: "Base", beforeCents: 2970, afterCents: 297000, percent: 9900 }]);
  });

  test("sem limite não alerta; limite absurdo é recusado", async () => {
    const c = await setup();
    const result = await c.me.mutation(api.catalog.importProducts, {
      organizationId: c.organizationId,
      products: [{ code: "A1", name: "Base", priceCents: 297000 }],
      dryRun: true,
    });
    expect(result.diff.priceAlertCount).toBe(0);
    await expect(
      c.me.mutation(api.catalog.importProducts, { organizationId: c.organizationId, products: [], dryRun: true, options: { priceAlertPercent: -1 } }),
    ).rejects.toThrow(/percentual/);
  });
});

describe("desfazer importação", () => {
  async function importWithRun(c: Ctx, products: Array<Record<string, unknown>>, options?: Record<string, unknown>) {
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId, fileName: "planilha.xlsx" });
    const result = await runImport(c, products, options, runId);
    await c.me.mutation(api.catalogImportRuns.finishRun, { organizationId: c.organizationId, runId, created: result.created, updated: result.updated, missingChanged: 0 });
    return { runId, result };
  }
  const undo = (c: Ctx, runId: Id<"catalogImportRuns">) => c.me.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId });

  test("remove o que foi criado e devolve o que foi alterado", async () => {
    const c = await setup();
    const before = await c.doc("A1");
    const { runId } = await importWithRun(c, [
      { code: "A1", name: "Base", priceCents: 9999, brand: "Outra", clear: ["category"] },
      { code: "N1", name: "Novo", priceCents: 100 },
    ]);
    expect(await c.doc("N1")).not.toBeNull();
    expect((await c.doc("A1"))!.priceCents).toBe(9999);
    const done = await undo(c, runId);
    expect(done).toMatchObject({ done: true, reverted: 2, skipped: 0 });
    expect(await c.doc("N1")).toBeNull();
    const a1 = await c.doc("A1");
    expect(a1).toMatchObject({ priceCents: 2970, brand: "Corviva", category: "Maquiagem", description: "Cobertura média" });
    expect(a1!.searchText).toBe(before!.searchText);
    expect(a1!._id).toBe(before!._id);
    expect(a1!.createdAt).toBe(before!.createdAt);
  });

  test("o texto de busca é recalculado ao desfazer (o antes pode ser de quando a busca não lia atributos)", async () => {
    const c = await setup();
    const { runId } = await importWithRun(c, [{ code: "C3", name: "Esmalte", priceCents: 600 }]);
    // Simula o "antes" gravado por uma versão antiga: atributo sem o valor no texto de busca.
    await c.t.run(async (ctx) => {
      const change = (await ctx.db.query("catalogImportChanges").collect()).find((x) => x.runId === runId)!;
      const before = change.before as Record<string, unknown>;
      await ctx.db.patch(change._id, { before: { ...before, attributes: [{ name: "Ocasião", value: "noite" }], searchText: "c3 esmalte" } });
    });
    await undo(c, runId);
    const c3 = await c.doc("C3");
    expect(c3!.priceCents).toBe(500);
    expect(c3!.searchText).toContain("noite");
  });

  test("produto editado depois da importação fica como está", async () => {
    const c = await setup();
    const { runId } = await importWithRun(c, [{ code: "A1", name: "Base", priceCents: 5000 }, { code: "N1", name: "Novo", priceCents: 100 }]);
    tick();
    const a1 = await c.doc("A1");
    await c.me.mutation(api.catalog.updateProduct, { organizationId: c.organizationId, productId: a1!._id, product: { code: "A1", name: "Base", priceCents: 5100 } });
    const result = await undo(c, runId);
    expect(result).toMatchObject({ done: true, reverted: 1, skipped: 1 });
    expect((await c.doc("A1"))!.priceCents).toBe(5100);
    expect(await c.doc("N1")).toBeNull();
  });

  test("nunca exclui o que já existia antes da importação", async () => {
    const c = await setup();
    const { runId } = await importWithRun(c, [{ code: "A1", name: "Base", priceCents: 5000 }]);
    await undo(c, runId);
    expect((await c.all()).map((p) => p.code).sort()).toEqual(["A1", "B2", "C3"]);
  });

  test("item antigo com preço 0: em massa muda de visibilidade, disponibilidade, categoria e quem vê; planilha idem", async () => {
    const c = await setup();
    const id = (await c.doc("B2"))!._id;
    await c.t.run((ctx) => ctx.db.patch(id, { priceCents: 0 }));
    for (const change of [
      { kind: "visible" as const, visible: false },
      { kind: "availability" as const, availability: "unavailable" as const },
      { kind: "category" as const, category: "Outra" },
      { kind: "scope" as const, visibility: "admins" as const },
    ]) {
      const result = await c.me.mutation(api.catalog.bulkUpdateProducts, { organizationId: c.organizationId, productIds: [id], change });
      expect(result, change.kind).toMatchObject({ updated: 1, errors: [] });
    }
    expect(await c.doc("B2")).toMatchObject({ priceCents: 0, visible: false, availability: "unavailable", category: "Outra", visibility: "admins" });
    const line = { name: "Cera", brand: "Nova", priceCents: 0 };
    expect(await runImport(c, [{ code: "B2", ...line }, { code: "A1", ...line }, { code: "N1", ...line }], undefined)).toMatchObject({
      updated: 1, created: 0, errors: [{ index: 1 }, { index: 2 }],
    });
    expect((await c.doc("A1"))!.priceCents).toBe(2970);
  });

  test("ida à gestão desfeita: o código automático volta; se outro item o tomou, fica o novo", async () => {
    for (const taken of [false, true]) {
      const c = await setup();
      await c.me.mutation(api.catalog.createProduct, { organizationId: c.organizationId, product: { name: "Base X", priceCents: 1000 } });
      const id = (await c.doc("auto:base-x"))!._id;
      const code = async () => (await c.t.run((ctx) => ctx.db.get(id)))!.code;
      const { runId } = await importWithRun(c, [{ code: "auto:base-x", name: "Base X", priceCents: 1000, visibility: "admins" }]);
      const recoded = await code();
      expect(recoded).toMatch(/^auto:base-x~[a-z]/);
      if (taken) {
        await c.t.run(async (ctx) => {
          const { _id, _creationTime, ...c3 } = (await ctx.db.query("catalogItems").collect()).find((p) => p.code === "C3")!;
          await ctx.db.insert("catalogItems", { ...c3, code: "auto:base-x" });
        });
      }
      expect(await undo(c, runId)).toMatchObject({ done: true, reverted: 1 });
      expect(await code()).toBe(taken ? recoded : "auto:base-x");
      expect((await c.t.run((ctx) => ctx.db.get(id)))!.searchText).not.toMatch(taken ? /^$/ : /~/);
    }
  });

  test("só uma vez: desfazer de novo é recusado", async () => {
    const c = await setup();
    const { runId } = await importWithRun(c, [{ code: "N1", name: "Novo", priceCents: 100 }]);
    await undo(c, runId);
    await expect(undo(c, runId)).rejects.toThrow(/já foi desfeita/);
    const runs = await c.me.query(api.catalogImportRuns.listRuns, { organizationId: c.organizationId });
    expect(runs[0]).toMatchObject({ status: "undone", undoReverted: 1, undoSkipped: 0 });
  });

  test("importação interrompida (sem fechar) também pode ser desfeita", async () => {
    const c = await setup();
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined, runId);
    const runs = await c.me.query(api.catalogImportRuns.listRuns, { organizationId: c.organizationId });
    expect(runs[0].status).toBe("running");
    expect(await undo(c, runId)).toMatchObject({ done: true, reverted: 1 });
    expect(await c.doc("N1")).toBeNull();
  });

  test("o que foi escondido ou marcado indisponível por estar fora da planilha também volta", async () => {
    const c = await setup();
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    const ids = (await c.all()).filter((p) => p.code !== "A1").map((p) => p._id);
    await c.me.mutation(api.catalog.bulkUpdateProducts, { organizationId: c.organizationId, productIds: ids, change: { kind: "visible", visible: false }, runId });
    expect((await c.doc("B2"))!.visible).toBe(false);
    const result = await undo(c, runId);
    expect(result).toMatchObject({ done: true, reverted: 2 });
    expect((await c.doc("B2"))!.visible).toBe(true);
    expect((await c.doc("C3"))!.visible).toBe(true);
  });

  test("em lotes: mais de 100 mudanças pedem mais de uma chamada", async () => {
    const c = await setup();
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    const many = Array.from({ length: 100 }, (_, i) => ({ code: `X${i}`, name: `Produto ${i}`, priceCents: 100 }));
    await runImport(c, many, undefined, runId);
    await runImport(c, Array.from({ length: 20 }, (_, i) => ({ code: `Y${i}`, name: `Outro ${i}`, priceCents: 100 })), undefined, runId);
    expect((await c.all()).length).toBe(123);
    const first = await undo(c, runId);
    expect(first).toMatchObject({ done: false, reverted: 100, skipped: 0 });
    const second = await undo(c, runId);
    expect(second).toMatchObject({ done: true, reverted: 20, skipped: 0 });
    expect((await c.all()).length).toBe(3);
  });

  test("auditoria do desfazer e da importação", async () => {
    const c = await setup();
    const { runId } = await importWithRun(c, [{ code: "N1", name: "Novo", priceCents: 100 }]);
    await undo(c, runId);
    const audit = await c.t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).map((a) => a.description));
    expect(audit).toEqual(expect.arrayContaining([expect.stringMatching(/Importou produtos: 1 criados/), expect.stringMatching(/desfez uma importação \(1 produtos voltaram, 0 ficaram/)]));
  });
});

describe("importação: acesso e isolamento", () => {
  test("importa quem edita tudo (gerente incluído); com menos que isso, nada", async () => {
    const c = await setup();
    const manager = as(c.t, c.manager);
    const org = { organizationId: c.organizationId };
    const runId = await manager.mutation(api.catalogImportRuns.startRun, org);
    expect(await manager.query(api.catalogImportRuns.listRuns, org)).toHaveLength(1);
    await c.t.run(async (ctx) => {
      const member = (await ctx.db.query("teamMembers").collect()).find((m) => m.userId === c.manager)!;
      await ctx.db.patch(member._id, { permissions: { ...DEFAULT_PERMISSIONS.manager, catalog: "edit_own" } });
    });
    const denied = /não tem permissão para importar/;
    await expect(manager.mutation(api.catalogImportRuns.startRun, org)).rejects.toThrow(denied);
    await expect(manager.mutation(api.catalogImportRuns.undoRun, { ...org, runId })).rejects.toThrow(denied);
    await expect(manager.query(api.catalogImportRuns.listRuns, org)).rejects.toThrow(denied);
    await expect(manager.mutation(api.catalog.importProducts, { ...org, products: [{ name: "Novo", priceCents: 1 }] })).rejects.toThrow(denied);
  });

  test("outra organização não vê nem desfaz a rodada", async () => {
    const c = await setup();
    const other = await seed(c.t, "outra");
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined, runId);
    const stranger = as(c.t, other.admin);
    await expect(stranger.mutation(api.catalogImportRuns.undoRun, { organizationId: other.organizationId, runId })).rejects.toThrow(/não encontrada/);
    await expect(stranger.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId })).rejects.toThrow();
    expect(await stranger.query(api.catalogImportRuns.listRuns, { organizationId: other.organizationId })).toEqual([]);
    expect(await c.doc("N1")).not.toBeNull();
  });

  test("gravar com rodada de outra organização, fechada ou inexistente é recusado", async () => {
    const c = await setup();
    const other = await seed(c.t, "outra");
    const foreign = await as(c.t, other.admin).mutation(api.catalogImportRuns.startRun, { organizationId: other.organizationId });
    await expect(runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined, foreign)).rejects.toThrow(/encerrada/);
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    await c.me.mutation(api.catalogImportRuns.finishRun, { organizationId: c.organizationId, runId, created: 0, updated: 0, missingChanged: 0 });
    await expect(runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined, runId)).rejects.toThrow(/encerrada/);
    expect(await c.doc("N1")).toBeNull();
  });

  test("fechar a rodada recusa contagem inválida ou de uma rodada que não gravou nada", async () => {
    const c = await setup();
    const org = { organizationId: c.organizationId };
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, org);
    const finish = (over: { created?: number; updated?: number; missingChanged?: number }) =>
      c.me.mutation(api.catalogImportRuns.finishRun, { ...org, runId, created: 0, updated: 0, missingChanged: 0, ...over });
    const invalid = /contagens da importação não são válidas/;
    await expect(finish({ created: 1 })).rejects.toThrow(invalid);
    await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined, runId);
    for (const n of [NaN, Infinity, -1, 1.5, 1e9]) await expect(finish({ updated: n }), String(n)).rejects.toThrow(invalid);
    await finish({ created: 1 });
    expect((await c.me.query(api.catalogImportRuns.listRuns, org))[0]).toMatchObject({ status: "completed", created: 1 });
  });

  test("sem rodada, a importação funciona como sempre (compatibilidade)", async () => {
    const c = await setup();
    await runImport(c, [{ code: "N1", name: "Novo", priceCents: 100 }], undefined);
    expect(await c.t.run(async (ctx) => await ctx.db.query("catalogImportChanges").collect())).toEqual([]);
  });

  test("a prévia (dryRun) nunca guarda nada", async () => {
    const c = await setup();
    const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    await c.me.mutation(api.catalog.importProducts, { organizationId: c.organizationId, products: [{ code: "N1", name: "Novo", priceCents: 100 }], dryRun: true, runId });
    expect(await c.t.run(async (ctx) => await ctx.db.query("catalogImportChanges").collect())).toEqual([]);
  });
});

describe("importação: poda das rodadas antigas", () => {
  test("mantém as 10 últimas e apaga o 'antes' das mais antigas", async () => {
    const c = await setup();
    const ids: Id<"catalogImportRuns">[] = [];
    for (let i = 0; i < 12; i++) {
      tick();
      const runId = await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
      ids.push(runId);
      await runImport(c, [{ code: `P${i}`, name: `Produto ${i}`, priceCents: 100 }], undefined, runId);
      await c.me.mutation(api.catalogImportRuns.finishRun, { organizationId: c.organizationId, runId, created: 1, updated: 0, missingChanged: 0 });
      await c.t.finishAllScheduledFunctions(vi.runAllTimers);
    }
    const runs = await c.t.run(async (ctx) => await ctx.db.query("catalogImportRuns").collect());
    expect(runs).toHaveLength(10);
    expect(runs.map((r) => r._id)).not.toContain(ids[0]);
    const changes = await c.t.run(async (ctx) => await ctx.db.query("catalogImportChanges").collect());
    expect(changes.every((ch) => ch.runId !== ids[0] && ch.runId !== ids[1])).toBe(true);
    expect(changes).toHaveLength(10);
  });
});

describe("importação: a poda poupa rodada em andamento", () => {
  test("rodada gravando ou sendo desfeita não é apagada, nem pela poda já agendada", async () => {
    const c = await setup();
    const start = async () => {
      tick();
      return await c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    };
    const finish = (runId: Id<"catalogImportRuns">) =>
      c.me.mutation(api.catalogImportRuns.finishRun, { organizationId: c.organizationId, runId, created: 0, updated: 0, missingChanged: 0 });
    const undoing = await start();
    await runImport(c, Array.from({ length: 100 }, (_, i) => ({ code: `X${i}`, name: `Produto ${i}`, priceCents: 100 })), undefined, undoing);
    await runImport(c, [{ code: "Y1", name: "Outro", priceCents: 100 }], undefined, undoing);
    await finish(undoing);
    const running = await start();
    await runImport(c, [{ code: "R1", name: "Rodando", priceCents: 100 }], undefined, running);
    expect(await c.me.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId: undoing })).toMatchObject({ done: false });
    for (let i = 0; i < 11; i++) await finish(await start());
    await c.t.finishAllScheduledFunctions(vi.runAllTimers);
    await c.t.mutation(internal.catalogImportRuns.internalPruneRun, { runId: undoing });
    await c.t.mutation(internal.catalogImportRuns.internalPruneRun, { runId: running });
    const { runs, changes } = await c.t.run(async (ctx) => ({
      runs: (await ctx.db.query("catalogImportRuns").collect()).map((r) => r._id),
      changes: await ctx.db.query("catalogImportChanges").collect(),
    }));
    expect(runs).toContain(undoing);
    expect(runs).toContain(running);
    expect(runs).toHaveLength(12);
    expect(changes.filter((x) => x.runId === undoing)).toHaveLength(101);
    expect(changes.filter((x) => x.runId === running)).toHaveLength(1);
    expect(await c.me.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId: undoing })).toMatchObject({ done: true, reverted: 1 });
  });
});

describe("desfazer em cadeia", () => {
  test("criar e depois alterar: desfazer da mais nova para a mais antiga remove o produto", async () => {
    const c = await setup();
    const open = () => c.me.mutation(api.catalogImportRuns.startRun, { organizationId: c.organizationId });
    const close = (runId: Id<"catalogImportRuns">) =>
      c.me.mutation(api.catalogImportRuns.finishRun, { organizationId: c.organizationId, runId, created: 0, updated: 0, missingChanged: 0 });
    const run1 = await open();
    await runImport(c, [{ code: "Z9", name: "Teste", priceCents: 1000 }], { creation: "hidden" }, run1);
    await close(run1);
    tick();
    const run2 = await open();
    await runImport(c, [{ code: "Z9", name: "Teste", priceCents: 1500 }], { updateFields: ["price"] }, run2);
    await close(run2);
    tick();
    expect(await c.me.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId: run2 })).toMatchObject({ done: true, reverted: 1, skipped: 0 });
    expect((await c.doc("Z9"))!.priceCents).toBe(1000);
    tick();
    expect(await c.me.mutation(api.catalogImportRuns.undoRun, { organizationId: c.organizationId, runId: run1 })).toMatchObject({ done: true, reverted: 1, skipped: 0 });
    expect(await c.doc("Z9")).toBeNull();
  });
});
