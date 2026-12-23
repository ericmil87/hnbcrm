/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import type { FunctionReturnType } from "convex/server";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  AVAILABLE_WITHOUT_STOCK,
  setItemAvailabilityCore,
  type AvailabilityActor,
  type AvailabilityPatch,
} from "./lib/catalogAvailabilityOps";
import { ITEM_AVAILABILITY_DENIED, ITEM_NOT_FOUND, aiCatalogViewer, canSetAvailability, restCatalogViewer } from "./lib/catalogAccess";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-10T12:00:00Z"));
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

async function seed(slug = "org-um", opts: { teamUpdates?: boolean; module?: boolean } = {}) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog: opts.module ?? true },
        ...(opts.teamUpdates ? { catalog: { memberItems: { teamUpdatesAvailability: true } } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    const person = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    return { organizationId, ana: await person("Ana", "admin"), bia: await person("Bia", "agent") };
  });
  return {
    ...s,
    admin: t.withIdentity({ subject: `${s.ana.userId}|s1` }),
    agent: t.withIdentity({ subject: `${s.bia.userId}|s2` }),
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function item(s: Seed, extra: Partial<Doc<"catalogItems">> = {}) {
  return await t.run((ctx) =>
    ctx.db.insert("catalogItems", {
      organizationId: s.organizationId, code: "A1", name: "Sala Comercial", aliases: [], priceCents: 1000,
      availability: "available", visible: true, imageUrls: [], tags: [], attributes: [], variants: [],
      sortName: "sala comercial", searchText: "sala comercial", visibility: "team", scopeKey: "team",
      createdAt: 1, updatedAt: 1, ...extra,
    }),
  );
}
const read = (id: Id<"catalogItems">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const logs = () => t.run((ctx) => ctx.db.query("auditLogs").collect());
const set = api.catalogAvailability.setItemAvailability;

describe("acesso (permissão separada da edição)", () => {
  test("regra desligada: quem não edita não muda", async () => {
    const s = await seed();
    const itemId = await item(s);
    await expect(s.agent.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow(ITEM_AVAILABILITY_DENIED);
    await expect(s.agent.mutation(api.catalogAvailability.confirmItemAvailability, { itemId })).rejects.toThrow(
      ITEM_AVAILABILITY_DENIED,
    );
    expect(await logs()).toEqual([]);
  });

  test("regra ligada: marca reservado em item da equipe, sem poder editar o preço", async () => {
    const s = await seed("org-um", { teamUpdates: true });
    const itemId = await item(s);
    await s.agent.mutation(set, { itemId, availability: "reserved" });
    expect((await read(itemId)).availability).toBe("reserved");
    await expect(
      s.agent.mutation(api.catalog.updateProduct, {
        organizationId: s.organizationId, productId: itemId, product: { name: "Sala Comercial", priceCents: 1 },
      }),
    ).rejects.toThrow();
  });

  test("regra ligada: item de gestão de outra pessoa é como inexistente", async () => {
    const s = await seed("org-um", { teamUpdates: true });
    const itemId = await item(s, { visibility: "admins", scopeKey: "admins", ownerMemberId: s.ana.memberId });
    await expect(s.agent.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow(ITEM_NOT_FOUND);
    expect(await s.agent.query(api.catalogAvailability.listAvailabilityHistory, { itemId })).toEqual([]);
  });

  test("regra ligada: o dono vê o próprio item de gestão, mas a regra da equipe não o alcança", async () => {
    const s = await seed("org-um", { teamUpdates: true });
    const itemId = await item(s, { visibility: "admins", scopeKey: "admins", ownerMemberId: s.bia.memberId });
    await expect(s.agent.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow(ITEM_AVAILABILITY_DENIED);
  });

  test("catalog: none nunca altera, nem com a regra ligada, nem pela chave (pessoa ou IA)", async () => {
    const s = await seed("org-um", { teamUpdates: true });
    const itemId = await item(s);
    const none = { ...DEFAULT_PERMISSIONS.agent, catalog: "none" as const };
    const robotId = await t.run(async (ctx) => {
      await ctx.db.patch(s.bia.memberId, { permissions: none });
      return await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Robô", role: "ai", type: "ai", status: "active", createdAt: 1, updatedAt: 1,
      });
    });
    await expect(s.agent.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow(ITEM_NOT_FOUND);
    await expect(s.agent.mutation(api.catalogAvailability.confirmItemAvailability, { itemId })).rejects.toThrow(ITEM_NOT_FOUND);
    expect(await s.agent.query(api.catalogAvailability.listAvailabilityHistory, { itemId })).toEqual([]);
    expect(
      await s.agent.mutation(api.catalog.bulkUpdateProducts, {
        organizationId: s.organizationId, productIds: [itemId], change: { kind: "availability", availability: "reserved" },
      }),
    ).toEqual({ updated: 0, unchanged: 0, errors: [] });
    for (const memberId of [s.ana.memberId, robotId]) {
      const asKey = (permissions: Permissions) =>
        t.run(async (ctx) => canSetAvailability(await restCatalogViewer(ctx, s.organizationId, memberId, permissions), (await ctx.db.get(itemId))!));
      expect(await asKey(none)).toBe(false);
      // Nem com a chave liberada: o atalho da equipe é só de pessoa, no app.
      expect(await asKey(DEFAULT_PERMISSIONS.admin)).toBe(memberId === s.ana.memberId);
    }
    expect((await read(itemId)).availability).toBe("available");
    expect(await logs()).toEqual([]);
  });

  test("outra organização: não encontrado", async () => {
    const s = await seed();
    const other = await seed("org-dois");
    const itemId = await item(s);
    await expect(other.admin.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow(ITEM_NOT_FOUND);
    expect(await other.admin.query(api.catalogAvailability.listAvailabilityHistory, { itemId })).toEqual([]);
  });

  test("módulo desligado: escrita recusa, leitura vazia", async () => {
    const s = await seed("org-um", { module: false });
    const itemId = await item(s);
    await expect(s.admin.mutation(set, { itemId, availability: "reserved" })).rejects.toThrow("Módulo não habilitado");
    expect(await s.admin.query(api.catalogAvailability.listAvailabilityHistory, { itemId })).toEqual([]);
  });

  test("a IA não altera; sistema de outra organização também não", async () => {
    const s = await seed();
    const other = await seed("org-dois");
    const itemId = await item(s);
    const run = (by: AvailabilityActor, patch: AvailabilityPatch) =>
      t.run(async (ctx) =>
        setItemAvailabilityCore(ctx, { item: (await ctx.db.get(itemId))!, by, patch, now: Date.now() }),
      );
    await expect(run(aiCatalogViewer(s.organizationId), { availability: "reserved" })).rejects.toThrow(
      ITEM_AVAILABILITY_DENIED,
    );
    await expect(run({ kind: "system", organizationId: other.organizationId }, { quantity: 1 })).rejects.toThrow(
      ITEM_NOT_FOUND,
    );
    await run({ kind: "system", organizationId: s.organizationId }, { quantity: 1 });
    expect((await logs())[0]).toMatchObject({ actorType: "system" });
  });
});

describe("escrita, carimbos e auditoria", () => {
  test("mudança carimba, sobe updatedAt e audita só os três campos", async () => {
    const s = await seed();
    const itemId = await item(s);
    const now = Date.now();
    const result = await s.admin.mutation(set, { itemId, quantity: 0, note: "  até 15/01 " });
    expect(result).toEqual({
      availability: "unavailable", quantity: 0, availabilityNote: "até 15/01", changed: true, needsReopenConfirm: false,
    });
    expect(await read(itemId)).toMatchObject({
      availability: "unavailable", quantity: 0, availabilityNote: "até 15/01", updatedAt: now,
      availabilityUpdatedAt: now, availabilityUpdatedBy: s.ana.memberId, availabilityCheckedAt: now,
    });
    const [log] = await logs();
    expect(log).toMatchObject({ entityType: "catalogItem", entityId: itemId, actorId: s.ana.memberId });
    expect(log.changes).toEqual({
      before: { availability: "available" },
      after: { availability: "unavailable", quantity: 0, availabilityNote: "até 15/01" },
    });

    const removed = await s.admin.mutation(set, { itemId, quantity: null, note: "" });
    expect(removed).toMatchObject({ availability: "unavailable", changed: true });
    const doc = await read(itemId);
    expect(doc.quantity).toBeUndefined();
    expect(doc.availabilityNote).toBeUndefined();
  });

  test("reabertura pede confirmação", async () => {
    const s = await seed();
    const itemId = await item(s, { availability: "unavailable", quantity: 0 });
    expect(await s.admin.mutation(set, { itemId, quantity: 2 })).toMatchObject({
      availability: "unavailable", needsReopenConfirm: true,
    });
    expect(await s.admin.mutation(set, { itemId, reopen: true })).toMatchObject({ availability: "available" });
  });

  test("sem mudança real não grava nem audita", async () => {
    const s = await seed();
    const itemId = await item(s);
    expect(await s.admin.mutation(set, { itemId, availability: "available" })).toMatchObject({ changed: false });
    expect(await read(itemId)).toMatchObject({ updatedAt: 1 });
    expect((await read(itemId)).availabilityUpdatedAt).toBeUndefined();
    expect(await logs()).toEqual([]);
  });

  test("confirmar só renova availabilityCheckedAt", async () => {
    const s = await seed();
    const itemId = await item(s);
    const { checkedAt } = await s.admin.mutation(api.catalogAvailability.confirmItemAvailability, { itemId });
    const doc = await read(itemId);
    expect(doc).toMatchObject({ availabilityCheckedAt: checkedAt, updatedAt: 1 });
    expect(doc.availabilityUpdatedAt).toBeUndefined();
    expect((await logs())[0].metadata).toEqual({ change: "availability_confirmed" });
  });

  test("histórico: mudanças, confirmações e edições do cadastro, sem preço nem nome", async () => {
    const s = await seed();
    const itemId = await item(s);
    await s.admin.mutation(set, { itemId, availability: "reserved" });
    vi.advanceTimersByTime(1000);
    await s.admin.mutation(api.catalogAvailability.confirmItemAvailability, { itemId });
    const product = { name: "Sala Comercial", priceCents: 5000, availability: "reserved" as const };
    // Só preço: não entra.
    await s.admin.mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: itemId, product });
    await s.admin.mutation(api.catalog.updateProduct, {
      organizationId: s.organizationId, productId: itemId, product: { ...product, availability: "available" },
    });
    const history = await s.admin.query(api.catalogAvailability.listAvailabilityHistory, { itemId });
    expect(history.map((h) => h.kind)).toEqual(["change", "confirm", "change"]);
    expect(history[0]).toMatchObject({ actorName: "Ana", from: { availability: "reserved" }, to: { availability: "available" } });
    expect(history[2].from).toEqual({ availability: "available" });
    expect(JSON.stringify(history)).not.toContain("5000");
    expect(await s.admin.query(api.catalogAvailability.listAvailabilityHistory, { itemId, limit: 1 })).toHaveLength(1);
    // Quem vê o item vê o histórico, mesmo sem poder mudar.
    expect(await s.agent.query(api.catalogAvailability.listAvailabilityHistory, { itemId })).toHaveLength(3);
  });

  test("desfazer a importação não toca item cuja disponibilidade mudou depois, e ignora a confirmação", async () => {
    const s = await seed();
    const importOne = async (priceCents: number) => {
      const runId = await s.admin.mutation(api.catalogImportRuns.startRun, { organizationId: s.organizationId });
      await s.admin.mutation(api.catalog.importProducts, {
        organizationId: s.organizationId, runId, dryRun: false,
        products: [{ code: "C1", name: "Cadeira", priceCents }, { code: "C2", name: "Mesa", priceCents }],
      });
      return runId;
    };
    await importOne(100);
    vi.advanceTimersByTime(1000);
    const runId = await importOne(200);
    const all = await t.run((ctx) => ctx.db.query("catalogItems").collect());
    const [chair, table] = ["C1", "C2"].map((code) => all.find((p) => p.code === code)!);
    vi.advanceTimersByTime(1000);
    await s.admin.mutation(set, { itemId: chair._id, availability: "reserved" });
    await s.admin.mutation(api.catalogAvailability.confirmItemAvailability, { itemId: table._id });
    expect(
      await s.admin.mutation(api.catalogImportRuns.undoRun, { organizationId: s.organizationId, runId }),
    ).toMatchObject({ reverted: 1, skipped: 1 });
    expect((await read(chair._id)).priceCents).toBe(200);
    expect((await read(table._id)).priceCents).toBe(100);
  });
});

describe("histórico por cursor", () => {
  const page = api.catalogAvailability.listAvailabilityHistoryPage;

  test("percorre tudo, mais novas primeiro, igual à lista; registro que não é de disponibilidade encurta a página", async () => {
    const s = await seed();
    const itemId = await item(s);
    for (const availability of ["reserved", "unavailable", "available"] as const) {
      await s.admin.mutation(set, { itemId, availability });
      vi.advanceTimersByTime(1000);
    }
    await t.run((ctx) =>
      ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType: "catalogItem", entityId: itemId, action: "update", actorType: "system",
        description: "Alterou o preço", severity: "low", createdAt: Date.now(),
      }),
    );
    const all: unknown[] = [];
    const sizes: number[] = [];
    for (let cursor: string | null = null; ; ) {
      const result: FunctionReturnType<typeof page> = await s.agent.query(page, { itemId, paginationOpts: { numItems: 1, cursor } });
      all.push(...result.page);
      sizes.push(result.page.length);
      if (result.isDone) break;
      cursor = result.continueCursor;
    }
    expect(sizes[0]).toBe(0);
    expect(all).toHaveLength(3);
    expect(all).toEqual(await s.agent.query(api.catalogAvailability.listAvailabilityHistory, { itemId }));
  });

  test("item que a pessoa não vê, ou de outra organização: página vazia e encerrada", async () => {
    const s = await seed();
    const other = await seed("org-dois");
    const itemId = await item(s, { visibility: "admins", scopeKey: "admins" });
    await s.admin.mutation(set, { itemId, availability: "reserved" });
    const empty = { page: [], isDone: true, continueCursor: "" };
    const paginationOpts = { numItems: 10, cursor: null };
    expect(await s.agent.query(page, { itemId, paginationOpts })).toEqual(empty);
    expect(await other.admin.query(page, { itemId, paginationOpts })).toEqual(empty);
    expect((await s.admin.query(page, { itemId, paginationOpts })).page).toHaveLength(1);
  });
});

describe("os caminhos do item inteiro passam pelo carimbo", () => {
  const STAMP = { availabilityUpdatedAt: expect.any(Number), availabilityUpdatedBy: expect.any(String) };
  const history = (s: Seed, itemId: Id<"catalogItems">) =>
    s.admin.query(api.catalogAvailability.listAvailabilityHistory, { itemId });
  const LATER = 5 * 60_000;

  test("cadastro e importação carimbam quem criou, sem entrada no histórico", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const id = await s.admin.mutation(api.catalog.createProduct, { ...org, product: { code: "N1", name: "Mesa", priceCents: 1 } });
    await s.admin.mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [{ code: "N2", name: "Banco", priceCents: 1 }] });
    const all = await t.run((ctx) => ctx.db.query("catalogItems").collect());
    expect(all).toHaveLength(2);
    for (const doc of all) {
      expect(doc).toMatchObject({ availabilityUpdatedAt: Date.now(), availabilityUpdatedBy: s.ana.memberId });
      expect(doc.availabilityCheckedAt).toBeUndefined();
    }
    expect(await history(s, id)).toEqual([]);
  });

  test("formulário, massa (um e vários) e importação: carimbo e UMA entrada no histórico; editar só o preço não carimba", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const a = await item(s, { code: "A1" });
    const b = await item(s, { code: "B1" });
    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: a, product: { name: "Sala", priceCents: 9, availability: "available" } });
    await s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [a, b], change: { kind: "priceAdjust", percent: 10 } });
    expect((await read(a)).availabilityUpdatedAt).toBeUndefined();
    expect(await history(s, a)).toEqual([]);

    const bulk = (productIds: Id<"catalogItems">[], availability: "reserved" | "on_request") =>
      s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds, change: { kind: "availability", availability } });
    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: a, product: { name: "Sala", priceCents: 9, availability: "unavailable" } });
    expect(await read(a)).toMatchObject({ availability: "unavailable", ...STAMP, availabilityCheckedAt: Date.now() });
    expect(await history(s, a)).toHaveLength(1);
    vi.advanceTimersByTime(LATER);
    await bulk([a], "reserved");
    expect(await history(s, a)).toHaveLength(2);
    await bulk([a, b], "on_request");
    expect(await history(s, a)).toHaveLength(3);
    expect(await history(s, b)).toMatchObject([{ actorName: "Ana", from: { availability: "available" }, to: { availability: "on_request" } }]);

    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, org);
    const before = await read(b);
    vi.advanceTimersByTime(LATER);
    await s.admin.mutation(api.catalog.importProducts, {
      ...org, dryRun: false, runId, products: [{ code: "B1", name: "Sala Comercial", priceCents: 1100, availability: "reserved" }],
    });
    expect(await read(b)).toMatchObject({ availability: "reserved", availabilityUpdatedAt: Date.now() });
    expect(await history(s, b)).toHaveLength(2);
    // Desfazer volta o estado e os carimbos de antes, e conta no histórico.
    await s.admin.mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    expect(await read(b)).toMatchObject({ availability: "on_request", availabilityUpdatedAt: before.availabilityUpdatedAt });
    expect((await history(s, b))[0]).toMatchObject({ from: { availability: "reserved" }, to: { availability: "on_request" } });
  });

  test("quantidade em 0: massa recusa a linha; formulário e importação não reabrem, e reimportar não muda nada", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const itemId = await item(s, { availability: "unavailable", quantity: 0 });
    expect(
      await s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId], change: { kind: "availability", availability: "available" } }),
    ).toEqual({ updated: 0, unchanged: 0, errors: [{ itemId, name: "Sala Comercial", message: AVAILABLE_WITHOUT_STOCK }] });
    const product = { code: "A1", name: "Sala Comercial", priceCents: 1000, availability: "available" as const };
    expect(await s.admin.mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [product] })).toMatchObject({ updated: 0, unchanged: 1 });
    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: itemId, product });
    expect(await read(itemId)).toMatchObject({ availability: "unavailable", quantity: 0 });
    expect(await history(s, itemId)).toEqual([]);
  });
});
