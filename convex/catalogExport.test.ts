/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import type { Id } from "./_generated/dataModel";
import * as XLSX from "xlsx";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type Role = "admin" | "manager" | "agent";

async function seed(t: TestConvex<typeof schema>, slug: string, catalog = true) {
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
      await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name: role,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return userId;
    };
    return { organizationId, admin: await member("admin"), manager: await member("manager"), agent: await member("agent") };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });

async function addProducts(t: TestConvex<typeof schema>, admin: string, organizationId: Id<"organizations">) {
  const create = (product: { code: string; name: string; brand?: string; category?: string; priceCents: number; visible?: boolean }) =>
    as(t, admin).mutation(api.catalog.createProduct, { organizationId, product });
  await create({ code: "A1", name: "Base Líquida", brand: "Marca A", category: "Maquiagem", priceCents: 2970 });
  await create({ code: "B2", name: "Shampoo", brand: "Marca B", category: "Cabelos", priceCents: 4500, visible: false });
  await create({ code: "C3", name: "Esmalte", category: "Manicure", priceCents: 990 });
}

async function run(t: TestConvex<typeof schema>) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

const readFile = async (t: TestConvex<typeof schema>, storageId: Id<"_storage">) =>
  await t.run(async (ctx) => await (await ctx.storage.get(storageId))!.arrayBuffer());

describe("exportação do catálogo: acesso", () => {
  test("vale a permissão catalog:edit_all, não o papel: gerente exporta, atendente só se receber a permissão", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin, manager, agent } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    const denied = /não tem permissão para exportar/;
    const setCatalog = (userId: string, catalog: "edit_own" | "edit_all", role: Role) =>
      t.run(async (ctx) => {
        const member = (await ctx.db.query("teamMembers").collect()).find((m) => m.userId === userId)!;
        await ctx.db.patch(member._id, { permissions: { ...DEFAULT_PERMISSIONS[role], catalog } });
      });
    await expect(as(t, agent).mutation(api.catalogExport.createExport, { organizationId, format: "xlsx" })).rejects.toThrow(denied);
    await expect(as(t, agent).query(api.catalogExport.listExports, { organizationId })).rejects.toThrow(denied);
    for (const [userId, before] of [[manager, null], [agent, "edit_all"]] as const) {
      if (before) await setCatalog(userId, before, "agent");
      const jobId = await as(t, userId).mutation(api.catalogExport.createExport, { organizationId, format: "xlsx" });
      await run(t);
      expect((await as(t, userId).query(api.catalogExport.listExports, { organizationId })).map((j: { _id: string }) => j._id)).toContain(jobId);
      expect(await as(t, userId).query(api.catalogExport.downloadUrl, { organizationId, jobId })).toEqual(expect.any(String));
      await setCatalog(admin, "edit_own", "admin");
      await expect(as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv" })).rejects.toThrow(denied);
      await expect(as(t, admin).query(api.catalogExport.listExports, { organizationId })).rejects.toThrow(denied);
      await expect(as(t, admin).query(api.catalogExport.downloadUrl, { organizationId, jobId })).rejects.toThrow(denied);
    }
  });

  test("módulo desligado recusa; sem sessão recusa", async () => {
    const t = convexTest(schema, modules);
    const off = await seed(t, "sem-catalogo", false);
    await expect(as(t, off.admin).mutation(api.catalogExport.createExport, { organizationId: off.organizationId, format: "csv" })).rejects.toThrow();
    expect(await as(t, off.admin).query(api.catalogExport.listExports, { organizationId: off.organizationId })).toEqual([]);
    await expect(t.mutation(api.catalogExport.createExport, { organizationId: off.organizationId, format: "csv" })).rejects.toThrow();
  });

  test("outra organização não exporta nem baixa o arquivo", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    await addProducts(t, a.admin, a.organizationId);
    const jobId = await as(t, a.admin).mutation(api.catalogExport.createExport, { organizationId: a.organizationId, format: "xlsx" });
    await run(t);
    await expect(as(t, b.admin).mutation(api.catalogExport.createExport, { organizationId: a.organizationId, format: "xlsx" })).rejects.toThrow();
    expect(await as(t, b.admin).query(api.catalogExport.downloadUrl, { organizationId: b.organizationId, jobId })).toBeNull();
    expect(await as(t, b.admin).query(api.catalogExport.listExports, { organizationId: b.organizationId })).toEqual([]);
    expect(await as(t, a.admin).query(api.catalogExport.downloadUrl, { organizationId: a.organizationId, jobId })).toEqual(expect.any(String));
  });
});

describe("exportação do catálogo em Configurações → Dados", () => {
  test("settings: manage não lista nem baixa a planilha pedida por outra pessoa; quem pediu, sim", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin, manager } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    const memberId = await t.run(async (ctx) => {
      const member = (await ctx.db.query("teamMembers").collect()).find((m) => m.userId === manager)!;
      await ctx.db.patch(member._id, { permissions: DEFAULT_PERMISSIONS.admin });
      return member._id;
    });
    const jobId = await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv" });
    await run(t);
    const contactsJob = await as(t, admin).mutation(api.exports.createExportJob, { organizationId, format: "csv", scope: "entity", entity: "contacts" });
    await run(t);
    const ids = (jobs: { _id: string }[]) => jobs.map((j) => j._id);

    const other = as(t, manager);
    expect(ids(await other.query(api.exports.getExportJobs, { organizationId }))).toEqual([contactsJob]);
    expect(await other.query(api.exports.getExportJob, { organizationId, jobId })).toBeNull();
    expect(await other.query(api.exports.getExportDownloadUrl, { organizationId, jobId })).toBeNull();
    // Pela chave de API do mesmo membro.
    expect(ids(await t.query(internal.exports.internalListExportJobs, { organizationId, actorMemberId: memberId }))).toEqual([contactsJob]);
    expect(await t.query(internal.exports.internalGetExportJob, { organizationId, jobId, actorMemberId: memberId })).toBeNull();

    expect(ids(await as(t, admin).query(api.exports.getExportJobs, { organizationId }))).toEqual([contactsJob, jobId]);
    expect(await as(t, admin).query(api.exports.getExportDownloadUrl, { organizationId, jobId })).toEqual(expect.any(String));
  });
});

describe("exportação do catálogo: arquivo", () => {
  test("Excel com todos os produtos, na ordem da lista, com auditoria", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    const jobId = await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "xlsx" });
    await run(t);
    const job = await t.run(async (ctx) => await ctx.db.get(jobId));
    expect(job).toMatchObject({ status: "completed", entity: "products", format: "xlsx", rowCount: 3 });
    expect(job!.resultFileName).toMatch(/^hnbcrm-produtos-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const book = XLSX.read(await readFile(t, job!.resultStorageId!), { type: "array" });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets["Produtos"], { raw: true });
    expect(rows.map((r) => r["Código"])).toEqual(["A1", "C3", "B2"]);
    expect(rows.find((r) => r["Código"] === "B2")).toMatchObject({ Preço: 45, Visível: "Não" });
    const audit = await t.run(async (ctx) => await ctx.db.query("auditLogs").collect());
    expect(audit.map((a) => a.description)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Solicitou exportação de Produtos \(XLSX\)/),
        expect.stringMatching(/Concluiu a exportação de Produtos \(XLSX\)$/),
      ]),
    );
  });

  test("CSV com filtro, colunas escolhidas e só os produtos da organização", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    await addProducts(t, a.admin, a.organizationId);
    await as(t, b.admin).mutation(api.catalog.createProduct, {
      organizationId: b.organizationId,
      product: { code: "Z9", name: "De outra loja", priceCents: 100 },
    });
    const jobId = await as(t, a.admin).mutation(api.catalogExport.createExport, {
      organizationId: a.organizationId,
      format: "csv",
      filter: { visibility: "visiveis", minPriceCents: 1000 },
      columns: ["nome", "preco"],
    });
    await run(t);
    const job = await t.run(async (ctx) => await ctx.db.get(jobId));
    expect(job).toMatchObject({ status: "completed", rowCount: 1 });
    const text = new TextDecoder().decode(await readFile(t, job!.resultStorageId!));
    expect(text.replace(/^﻿/, "").trimEnd().split("\r\n")).toEqual(["Código;Nome;Preço", "A1;Base Líquida;29,70"]);
  });

  test("campos do ramo ativos saem numa coluna cada", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const org = { organizationId: a.organizationId };
    const admin = as(t, a.admin);
    await admin.mutation(api.catalogFields.createFieldDef, { ...org, label: "Vagas", type: "number", unit: "un" });
    const fieldId = await admin.mutation(api.catalogFields.createFieldDef, { ...org, label: "Velho", type: "text" });
    await admin.mutation(api.catalog.createProduct, { ...org, product: { code: "A1", name: "Sala", priceCents: 100 }, fields: { vagas: 2, velho: "x" } });
    await admin.mutation(api.catalogFields.archiveFieldDef, { ...org, fieldId });
    const jobId = await admin.mutation(api.catalogExport.createExport, { ...org, format: "csv", filter: {}, columns: ["nome", "campos"] });
    await run(t);
    const job = await t.run(async (ctx) => await ctx.db.get(jobId));
    const text = new TextDecoder().decode(await readFile(t, job!.resultStorageId!));
    expect(text.replace(/^\uFEFF/, "").trimEnd().split("\r\n")).toEqual(["Código;Nome;Vagas", "A1;Sala;2"]);
  });

  test("só os produtos selecionados", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    const ids = await t.run(async (ctx) => (await ctx.db.query("catalogItems").collect()).filter((p) => p.code !== "A1").map((p) => p._id));
    const jobId = await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv", filter: { productIds: ids }, columns: ["nome"] });
    await run(t);
    const job = await t.run(async (ctx) => await ctx.db.get(jobId));
    expect(job).toMatchObject({ status: "completed", rowCount: 2 });
  });

  test("filtro sem resultado falha com mensagem clara e não deixa a fila presa", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    const empty = await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "xlsx", filter: { category: "Perfumes" } });
    await run(t);
    expect(await t.run(async (ctx) => await ctx.db.get(empty))).toMatchObject({ status: "failed", error: "Nenhum produto corresponde aos filtros escolhidos." });
    const again = await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "xlsx" });
    await run(t);
    expect(await t.run(async (ctx) => await ctx.db.get(again))).toMatchObject({ status: "completed" });
  });

  test("entrada inválida é recusada antes de criar a tarefa", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    const create = (args: Record<string, unknown>) =>
      as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv", ...args } as never);
    await expect(create({ columns: ["segredo"] })).rejects.toThrow(/Coluna desconhecida/);
    await expect(create({ filter: { minPriceCents: 10, maxPriceCents: 5 } })).rejects.toThrow(/mínimo passa/);
    await expect(create({ filter: { minPriceCents: -1 } })).rejects.toThrow(/inválido/);
    expect(await t.run(async (ctx) => await ctx.db.query("exportJobs").collect())).toEqual([]);
  });

  test("uma exportação por vez na organização", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin } = await seed(t, "loja");
    await addProducts(t, admin, organizationId);
    await as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv" });
    await expect(as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv" })).rejects.toThrow(/em andamento/);
    await run(t);
  });
});

describe("exportação do catálogo: visão e campos do ramo, como na lista", () => {
  test("`view` e `fieldFilters` saem pelas faixas de quem pediu; campo desconhecido recusa no pedido", async () => {
    const t = convexTest(schema, modules);
    const { organizationId, admin, agent } = await seed(t, "loja");
    await t.run(async (ctx) => {
      await ctx.db.insert("catalogFieldDefs", { organizationId, key: "quartos", label: "Quartos", type: "number", filterable: true, order: 0, createdAt: 1, updatedAt: 1 });
      const member = (await ctx.db.query("teamMembers").collect()).find((m) => m.userId === agent)!;
      await ctx.db.patch(member._id, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "edit_all" } });
    });
    const create = (who: string, name: string, quartos: number, extra: { visibility?: "admins" } = {}) =>
      as(t, who).mutation(api.catalog.createProduct, { organizationId, product: { code: name, name, priceCents: 100 }, fields: { quartos }, ...extra });
    await create(admin, "Casa", 3);
    await create(admin, "Kitnet", 1);
    await create(admin, "Cofre", 3, { visibility: "admins" });

    const exported = async (who: string, filter: Record<string, unknown>) => {
      const jobId = await as(t, who).mutation(api.catalogExport.createExport, { organizationId, format: "csv", filter } as never);
      await run(t);
      const job = (await t.run((ctx) => ctx.db.get(jobId as Id<"exportJobs">)))!;
      if (job.status !== "completed") return job.error;
      const text = new TextDecoder().decode(await readFile(t, job.resultStorageId!));
      return ["Casa", "Kitnet", "Cofre"].filter((name) => text.includes(name));
    };
    const three = [{ key: "quartos", op: "gte", value: 2 }];
    expect(await exported(admin, { fieldFilters: three })).toEqual(["Casa", "Cofre"]);
    expect(await exported(agent, { fieldFilters: three })).toEqual(["Casa"]);
    expect(await exported(admin, { view: "management" })).toEqual(["Cofre"]);
    expect(await exported(admin, { view: "company", fieldFilters: [{ key: "quartos", op: "eq", value: 1 }] })).toEqual(["Kitnet"]);
    expect(await exported(agent, { view: "management" })).toMatch(/Nenhum produto/);
    await expect(
      as(t, admin).mutation(api.catalogExport.createExport, { organizationId, format: "csv", filter: { fieldFilters: [{ key: "nada", op: "eq", value: 1 }] } }),
    ).rejects.toThrow();
  });
});
