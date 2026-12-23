/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { CATALOG_MANAGE_DENIED } from "./lib/catalogAccess";
import { MAX_FIELD_DEFS } from "./lib/catalogTypes";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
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

async function seed(slug = "org-um", catalog = true) {
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog } },
      createdAt: now,
      updatedAt: now,
    });
    const member = async (role: "admin" | "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      await ctx.db.insert("teamMembers", {
        organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return userId;
    };
    return { organizationId, admin: await member("admin"), manager: await member("manager"), agent: await member("agent") };
  });
  const as = (userId: string) => t.withIdentity({ subject: `${userId}|s1` });
  return {
    organizationId: ids.organizationId,
    admin: as(ids.admin),
    manager: as(ids.manager),
    agent: as(ids.agent),
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const list = (s: Seed, includeArchived?: boolean) =>
  s.admin.query(api.catalogFields.listFieldDefs, { organizationId: s.organizationId, includeArchived });
const create = (s: Seed, args: { label: string; type?: "text" | "number" | "select"; key?: string; options?: string[] }) =>
  s.admin.mutation(api.catalogFields.createFieldDef, {
    organizationId: s.organizationId,
    type: "text",
    ...args,
  });
const apply = (s: Seed, template: "imobiliaria" | "clinica" | "loja" | "outro") =>
  s.admin.mutation(api.catalogFields.applyTemplate, { organizationId: s.organizationId, template });
const settings = async (s: Seed) => (await t.run((ctx) => ctx.db.get(s.organizationId)))!.settings.catalog;
const audits = () => t.run((ctx) => ctx.db.query("auditLogs").collect());
const newItem = (s: Seed) =>
  s.admin.mutation(api.catalog.createProduct, {
    organizationId: s.organizationId,
    product: { code: "A1", name: "Sala Comercial", priceCents: 1000 },
  });
const read = (id: Id<"catalogItems">) => t.run((ctx) => ctx.db.get(id));

describe("definições de campo", () => {
  test("criar, editar, arquivar, restaurar e reordenar, com auditoria", async () => {
    const s = await seed();
    const a = await create(s, { label: "Quartos", type: "number" });
    const b = await create(s, { label: "Vista", type: "select", options: ["Mar", "Serra"] });
    expect((await list(s)).map((d) => [d.key, d.order, d.aiVisible, d.required, d.filterable])).toEqual([
      ["quartos", 0, true, false, false],
      ["vista", 1, true, false, false],
    ]);

    await s.admin.mutation(api.catalogFields.updateFieldDef, {
      organizationId: s.organizationId, fieldId: b, label: "Vista para", options: ["Mar"], filterable: true,
    });
    await s.admin.mutation(api.catalogFields.reorderFieldDefs, { organizationId: s.organizationId, fieldIds: [b] });
    expect((await list(s)).map((d) => d.key)).toEqual(["vista", "quartos"]);
    expect((await list(s))[0]).toMatchObject({ key: "vista", label: "Vista para", options: ["Mar"], filterable: true });

    await s.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: s.organizationId, fieldId: a });
    expect((await list(s)).map((d) => d.key)).toEqual(["vista"]);
    expect((await list(s, true)).map((d) => d.key)).toEqual(["vista", "quartos"]);
    // A chave do arquivado continua ocupada; o nome, não, e por isso restaurar passa a conflitar.
    await expect(create(s, { label: "Outro nome", key: "quartos" })).rejects.toThrow(/Já existe/);
    await create(s, { label: "Quartos" });
    await expect(
      s.admin.mutation(api.catalogFields.restoreFieldDef, { organizationId: s.organizationId, fieldId: a }),
    ).rejects.toThrow(/Já existe um campo chamado/);

    const logs = (await audits()).filter((l) => l.entityType === "catalogFieldDef");
    expect(logs).toHaveLength(5);
  });

  test("regras de chave, nome, opções e unidade", async () => {
    const s = await seed();
    await create(s, { label: "Área" });
    await expect(create(s, { label: "area" })).rejects.toThrow(/Já existe um campo chamado/);
    await expect(create(s, { label: "  " })).rejects.toThrow(/1 a 80/);
    await expect(create(s, { label: "x".repeat(81) })).rejects.toThrow(/1 a 80/);
    await expect(create(s, { label: "Chave", key: "api_token" })).rejects.toThrow(/reservada/);
    await expect(create(s, { label: "Lista", type: "select" })).rejects.toThrow(/opções/);
  });

  test("teto conta os arquivados", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_FIELD_DEFS - 1; i++) {
        await ctx.db.insert("catalogFieldDefs", {
          organizationId: s.organizationId, key: `c${i}`, label: `C${i}`, type: "text", order: i,
          archivedAt: 1, createdAt: 1, updatedAt: 1,
        });
      }
    });
    await expect(apply(s, "imobiliaria")).rejects.toThrow(/Limite de 60/);
    expect(await settings(s)).toBeUndefined();
    await create(s, { label: "Último" });
    await expect(create(s, { label: "Demais" })).rejects.toThrow(/Limite de 60/);
  });

  test("permissão, outra organização e módulo desligado", async () => {
    const s = await seed();
    const other = await seed("org-dois");
    const id = await create(s, { label: "Quartos" });
    for (const who of [s.manager, s.agent]) {
      expect(await who.query(api.catalogFields.listFieldDefs, { organizationId: s.organizationId })).toHaveLength(1);
      const organizationId = s.organizationId;
      await expect(who.mutation(api.catalogFields.createFieldDef, { organizationId, label: "X", type: "text" })).rejects.toThrow(CATALOG_MANAGE_DENIED);
      await expect(who.mutation(api.catalogFields.updateFieldDef, { organizationId, fieldId: id, label: "X" })).rejects.toThrow(CATALOG_MANAGE_DENIED);
      await expect(who.mutation(api.catalogFields.archiveFieldDef, { organizationId, fieldId: id })).rejects.toThrow(CATALOG_MANAGE_DENIED);
      await expect(who.mutation(api.catalogFields.reorderFieldDefs, { organizationId, fieldIds: [id] })).rejects.toThrow(CATALOG_MANAGE_DENIED);
      await expect(who.mutation(api.catalogFields.applyTemplate, { organizationId, template: "clinica" })).rejects.toThrow(CATALOG_MANAGE_DENIED);
    }
    await expect(
      other.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: other.organizationId, fieldId: id }),
    ).rejects.toThrow(/Campo não encontrado/);
    await expect(
      other.admin.mutation(api.catalogFields.reorderFieldDefs, { organizationId: other.organizationId, fieldIds: [id] }),
    ).rejects.toThrow(/Campo não encontrado/);
    await expect(other.admin.query(api.catalogFields.listFieldDefs, { organizationId: s.organizationId })).rejects.toThrow();

    // `catalog: none` não vê nem a configuração; permissão em `settings` não abre o catálogo.
    await t.run(async (ctx) => {
      const agent = (await ctx.db.query("teamMembers").collect()).find((m) => m.organizationId === s.organizationId && m.role === "agent")!;
      await ctx.db.patch(agent._id, { permissions: { ...DEFAULT_PERMISSIONS.admin, catalog: "none" } });
    });
    expect(await s.agent.query(api.catalogFields.listFieldDefs, { organizationId: s.organizationId })).toEqual([]);
    expect(await s.agent.query(api.catalogFields.listTemplates, { organizationId: s.organizationId })).toEqual([]);
    await expect(
      s.agent.mutation(api.catalogFields.createFieldDef, { organizationId: s.organizationId, label: "X", type: "text" }),
    ).rejects.toThrow(CATALOG_MANAGE_DENIED);

    const off = await seed("org-off", false);
    expect(await list(off)).toEqual([]);
    expect(await off.admin.query(api.catalogFields.listTemplates, { organizationId: off.organizationId })).toEqual([]);
    await expect(create(off, { label: "X" })).rejects.toThrow(/Módulo não habilitado/);
    await expect(apply(off, "clinica")).rejects.toThrow(/Módulo não habilitado/);
  });
});

describe("modelos por ramo", () => {
  test("aplicar duas vezes não duplica; outro ramo soma", async () => {
    const s = await seed();
    const first = await apply(s, "imobiliaria");
    expect(first.created).toHaveLength(11);
    expect(first.labelsApplied).toBe(true);
    const count = (await audits()).length;
    const second = await apply(s, "imobiliaria");
    expect(second).toMatchObject({ created: [], conflicts: [], labelsApplied: false });
    expect(second.skipped).toEqual(first.created);
    expect((await audits()).length).toBe(count);

    const third = await apply(s, "clinica");
    expect(third.created).toHaveLength(5);
    expect(third.labelsApplied).toBe(false);
    const defs = await list(s);
    expect(defs).toHaveLength(16);
    expect(new Set(defs.map((d) => d.order)).size).toBe(16);
    expect(await settings(s)).toEqual({ template: "clinica", labels: { singular: "Imóvel", plural: "Imóveis" } });
  });

  test("não altera campo existente e avisa conflito de tipo e de nome", async () => {
    const s = await seed();
    const own = await create(s, { label: "Meu bairro", type: "text", key: "bairro" });
    await create(s, { label: "Quartos (texto)", type: "text", key: "quartos" });
    await create(s, { label: "Cidade", key: "municipio" });
    await s.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: s.organizationId, fieldId: own });
    const result = await apply(s, "imobiliaria");
    expect(result.skipped).toEqual(["bairro"]);
    expect(result.conflicts).toEqual(["cidade", "quartos"]);
    expect(result.created).toHaveLength(8);
    const defs = await list(s, true);
    expect(defs.find((d) => d.key === "bairro")).toMatchObject({ label: "Meu bairro", archivedAt: expect.any(Number) });
    expect(defs.find((d) => d.key === "quartos")).toMatchObject({ type: "text" });
  });

  test("loja liga a extensão sem apagar as outras configurações; outro não grava nome", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: { ...org.settings, catalog: { released: true, aiSharesQuantity: true } },
      });
    });
    expect(await apply(s, "outro")).toMatchObject({ created: [], labelsApplied: false });
    expect(await apply(s, "loja")).toMatchObject({ created: [], labelsApplied: true });
    expect(await settings(s)).toEqual({
      released: true,
      aiSharesQuantity: true,
      template: "loja",
      labels: { singular: "Produto", plural: "Produtos" },
      extensions: { shop: true },
    });
  });

  test("listTemplates traz os seis", async () => {
    const s = await seed();
    const templates = await s.agent.query(api.catalogFields.listTemplates, { organizationId: s.organizationId });
    expect(templates.map((m) => m.template)).toEqual(["imobiliaria", "clinica", "hospedagem", "servicos", "loja", "outro"]);
  });
});

describe("setItemFields", () => {
  const set = (who: Seed["admin"], organizationId: Id<"organizations">, itemId: Id<"catalogItems">, fields: Record<string, string | number | boolean | string[] | null>) =>
    who.mutation(api.catalogFields.setItemFields, { organizationId, itemId, fields });

  test("mescla, remove, sobe updatedAt e audita; sem mudança não toca", async () => {
    const s = await seed();
    await apply(s, "imobiliaria");
    const id = await newItem(s);
    vi.advanceTimersByTime(1000);
    await set(s.admin, s.organizationId, id, { quartos: "3", finalidade: "venda", bairro: "Centro" });
    const after = (await read(id))!;
    expect(after.fields).toEqual({ quartos: 3, finalidade: "Venda", bairro: "Centro" });
    expect(after.updatedAt).toBeGreaterThan(after.createdAt);

    vi.advanceTimersByTime(1000);
    const logs = (await audits()).length;
    await set(s.admin, s.organizationId, id, { quartos: 3 });
    expect((await read(id))!.updatedAt).toBe(after.updatedAt);
    expect((await audits()).length).toBe(logs);

    await set(s.admin, s.organizationId, id, { bairro: null, quartos: 4 });
    expect((await read(id))!.fields).toEqual({ quartos: 4, finalidade: "Venda" });
    const last = (await audits()).at(-1)!;
    expect(last).toMatchObject({ entityType: "catalogItem", entityId: id });
    expect(last.changes).toEqual({ before: { bairro: "Centro", quartos: 3 }, after: { bairro: null, quartos: 4 } });

    // Editar o item pelo formulário não perde os campos.
    await s.admin.mutation(api.catalog.updateProduct, {
      organizationId: s.organizationId, productId: id, product: { name: "Sala Nova", priceCents: 2000 },
    });
    expect((await read(id))!.fields).toEqual({ quartos: 4, finalidade: "Venda" });
  });

  test("valor inválido não grava nada", async () => {
    const s = await seed();
    await apply(s, "imobiliaria");
    const id = await newItem(s);
    await expect(set(s.admin, s.organizationId, id, { bairro: "Centro", quartos: "três" })).rejects.toThrow(/Quartos: informe um número/);
    await expect(set(s.admin, s.organizationId, id, { nada: 1 })).rejects.toThrow(/Campo desconhecido/);
    expect((await read(id))!.fields).toBeUndefined();
  });

  test("obrigatório preenchido não se apaga; o que já faltava não trava; arquivado ou opcional se apaga", async () => {
    const s = await seed();
    const quartos = await create(s, { label: "Quartos", type: "number" });
    await create(s, { label: "Bairro", type: "text" });
    await create(s, { label: "Vista", type: "text" });
    const id = await newItem(s);
    await set(s.admin, s.organizationId, id, { quartos: 2, bairro: "Centro" });
    // `vista` vira obrigatório depois: o item antigo não a tem.
    await t.run(async (ctx) => {
      for (const def of await ctx.db.query("catalogFieldDefs").collect()) await ctx.db.patch(def._id, { required: true });
    });

    for (const empty of [null, "", "  "]) {
      await expect(set(s.admin, s.organizationId, id, { quartos: empty })).rejects.toThrow(/Quartos: preenchimento obrigatório/);
    }
    expect((await read(id))!.fields).toEqual({ quartos: 2, bairro: "Centro" });
    await set(s.admin, s.organizationId, id, { quartos: 3, vista: null });
    expect((await read(id))!.fields).toEqual({ quartos: 3, bairro: "Centro" });

    await s.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: s.organizationId, fieldId: quartos });
    await t.run(async (ctx) => {
      for (const def of await ctx.db.query("catalogFieldDefs").collect()) {
        if (def.key === "bairro") await ctx.db.patch(def._id, { required: false });
      }
    });
    await set(s.admin, s.organizationId, id, { bairro: null });
    expect((await read(id))!.fields).toEqual({ quartos: 3 });
  });

  test("arquivar não apaga o valor", async () => {
    const s = await seed();
    const fieldId = await create(s, { label: "Quartos", type: "number" });
    const id = await newItem(s);
    await set(s.admin, s.organizationId, id, { quartos: 2 });
    await s.admin.mutation(api.catalogFields.archiveFieldDef, { organizationId: s.organizationId, fieldId });
    expect((await read(id))!.fields).toEqual({ quartos: 2 });
    await expect(set(s.admin, s.organizationId, id, { quartos: 3 })).rejects.toThrow(/arquivado/);
  });

  test("negações: sem permissão de editar, outra organização, item de gestão alheio e módulo desligado", async () => {
    const s = await seed();
    const other = await seed("org-dois");
    await create(s, { label: "Quartos", type: "number" });
    const id = await newItem(s);
    await expect(set(s.agent, s.organizationId, id, { quartos: 1 })).rejects.toThrow(/não tem permissão/);
    await expect(set(other.admin, other.organizationId, id, { quartos: 1 })).rejects.toThrow(/Produto não encontrado/);
    await t.run((ctx) => ctx.db.patch(id, { visibility: "admins", scopeKey: "admins" }));
    await expect(set(s.agent, s.organizationId, id, { quartos: 1 })).rejects.toThrow(/Produto não encontrado/);
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { catalog: false } } });
    });
    await expect(set(s.admin, s.organizationId, id, { quartos: 1 })).rejects.toThrow(/Módulo não habilitado/);
    expect((await read(id))!.fields).toBeUndefined();
  });
});
