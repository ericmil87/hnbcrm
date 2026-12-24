/// <reference types="vite/client" />
/**
 * Contrato do catálogo modular: toda escrita grava o escopo, nenhuma regravação perde os campos novos, as tabelas novas
 * estão registradas (backup, purga, exclusão do item) e `settings.catalog` não se grava por `updateOrganization`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { BACKUP_TABLES } from "./exports";
import { normalizeProduct } from "./lib/catalog";
import { composeOrder } from "./lib/catalogOrder";
import { createCatalogSession, viewForModel } from "./lib/catalogAi";
import { parseAvailability } from "./lib/catalogImport";
import { CARRIED_FIELDS } from "./lib/catalogScope";
import { EXCLUDED_BACKUP_TABLES } from "./lib/exportSanitize";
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

async function seed(slug = "org-um") {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: `ana@${slug}.test` });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Ana", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, memberId };
  });
  return { ...s, admin: t.withIdentity({ subject: `${s.userId}|s1` }) };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const base = { code: "A1", name: "Sala Comercial", priceCents: 1000 };
const items = () => t.run((ctx) => ctx.db.query("catalogItems").collect());
const read = (id: Id<"catalogItems">) => t.run((ctx) => ctx.db.get(id));
const TEAM = { visibility: "team", scopeKey: "team" };

/** Item de gestão com todos os campos que o formulário não conhece. */
async function managedItem(s: Seed) {
  const id = await s.admin.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: base });
  const carried = await t.run(async (ctx) => {
    const fileId = await ctx.db.insert("files", {
      organizationId: s.organizationId, storageId: "x", name: "planta.pdf", mimeType: "application/pdf", size: 10,
      fileType: "other", uploadedBy: s.memberId, createdAt: 1,
    } as never);
    const extra = {
      ownerMemberId: s.memberId,
      fields: { quartos: 3, bairro: "Centro", mobiliado: true, entrega: "2027-01-15", extras: ["vaga", "piscina"] },
      quantity: 2,
      availabilityNote: "até 15/01",
      availabilityUpdatedAt: 5,
      availabilityUpdatedBy: s.memberId,
      availabilityCheckedAt: 6,
      link: "https://exemplo.test/a1",
      attachments: [{ fileId, name: "planta.pdf", mimeType: "application/pdf", size: 10 }],
      scheduledPrices: [{ priceCents: 900, startsAt: 1, endsAt: 2, label: "Lote 1" }],
    } satisfies Partial<Doc<"catalogItems">>;
    await ctx.db.patch(id, { ...extra, visibility: "admins", scopeKey: "admins" });
    return extra;
  });
  expect(Object.keys(carried).sort()).toEqual([...CARRIED_FIELDS].sort());
  return { id, expected: { ...carried, visibility: "admins", scopeKey: "admins" } };
}

describe("escopo gravado por todo caminho de criação", () => {
  test("createProduct, importação (normal e escondida)", async () => {
    const s = await seed();
    await s.admin.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: base });
    await s.admin.mutation(api.catalog.importProducts, {
      organizationId: s.organizationId, dryRun: false, products: [{ code: "B1", name: "Loja", priceCents: 1 }],
    });
    await s.admin.mutation(api.catalog.importProducts, {
      organizationId: s.organizationId, dryRun: false, options: { creation: "hidden" }, products: [{ code: "C1", name: "Galpão", priceCents: 1 }],
    });
    const all = await items();
    expect(all).toHaveLength(3);
    for (const item of all) expect(item, item.code).toMatchObject(TEAM);
  });

  test("item antigo (sem os campos) ganha o escopo em qualquer regravação, inclusive no desfazer", async () => {
    const s = await seed();
    const old = async (code: string) =>
      t.run((ctx) => ctx.db.insert("catalogItems", { organizationId: s.organizationId, ...normalizeProduct({ ...base, code, name: code }), createdAt: 1, updatedAt: 1 }));
    const [a, b, c] = [await old("A"), await old("B"), await old("C")];
    await s.admin.mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId: a, product: { name: "A2", priceCents: 1 } });
    await s.admin.mutation(api.catalog.bulkUpdateProducts, {
      organizationId: s.organizationId, productIds: [b], change: { kind: "availability", availability: "reserved" },
    });
    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, { organizationId: s.organizationId });
    await s.admin.mutation(api.catalog.importProducts, {
      organizationId: s.organizationId, dryRun: false, runId, products: [{ code: "C", name: "C", priceCents: 77 }],
    });
    expect(await read(c)).toMatchObject({ priceCents: 77, ...TEAM });
    await s.admin.mutation(api.catalogImportRuns.undoRun, { organizationId: s.organizationId, runId });
    expect(await read(c)).toMatchObject({ priceCents: 1000, updatedAt: 1, ...TEAM });
    expect(await read(a)).toMatchObject({ name: "A2", ...TEAM });
    expect(await read(b)).toMatchObject({ availability: "reserved", ...TEAM });
  });
});

describe("regravação não perde os campos que o formulário não conhece", () => {
  test("formulário, em massa, perfil, importação e desfazer", async () => {
    const s = await seed();
    const { id, expected } = await managedItem(s);
    const org = { organizationId: s.organizationId };

    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: id, product: { name: "Sala Nova", priceCents: 1100 } });
    expect(await read(id)).toMatchObject({ name: "Sala Nova", ...expected });

    await s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [id], change: { kind: "priceAdjust", percent: 10 } });
    expect(await read(id)).toMatchObject({ priceCents: 1210, ...expected });

    await t.run((ctx) =>
      ctx.db.insert("catalogProfileTraits", {
        ...org, name: "Uso", key: "uso", values: [{ value: "escritório", synonyms: [] }], multi: true, order: 0, createdAt: 1, updatedAt: 1,
      }),
    );
    const profiled = await s.admin.mutation(api.catalog.applyProfiles, {
      ...org, mode: "replace", items: [{ productId: id, profile: [{ key: "uso", values: ["escritório"] }] }],
    });
    expect(profiled.updated).toBe(1);
    expect(await read(id)).toMatchObject(expected);

    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, org);
    await s.admin.mutation(api.catalog.importProducts, { ...org, dryRun: false, runId, products: [{ code: "A1", name: "Da planilha", priceCents: 5 }] });
    expect(await read(id)).toMatchObject({ name: "Da planilha", ...expected });
    await s.admin.mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    expect(await read(id)).toMatchObject({ name: "Sala Nova", ...expected });
  });

  test("todo campo de catalogItems tem quem o preserve", () => {
    const known = new Set<string>([
      ...Object.keys(
        normalizeProduct({
          ...base, externalCode: "E", brand: "M", category: "C", description: "D", itemType: "service", compareAtPriceCents: 2000,
        }),
      ),
      "priceMode", // exclui `compareAtPriceCents`, por isso não sai da mesma entrada
      ...CARRIED_FIELDS,
      // Gravados à parte em cada escrita.
      "organizationId", "createdAt", "updatedAt", "imageFiles", "visibility", "scopeKey", "countedAs",
    ]);
    const lost = Object.keys(schema.tables.catalogItems.validator.fields).filter((field) => !known.has(field));
    expect(lost, "Campo novo em catalogItems: inclua em normalizeProduct ou em CARRIED_FIELDS (lib/catalogScope.ts), senão editar o item o apaga.").toEqual([]);
  });
});

describe("internalBackfillCatalogScope", () => {
  test("prévia não grava; real grava em páginas, corrige chave errada, é idempotente e não sobe updatedAt", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (const code of ["A", "B", "C"]) {
        await ctx.db.insert("catalogItems", { organizationId: s.organizationId, ...normalizeProduct({ ...base, code }), createdAt: 1, updatedAt: 1 });
      }
      await ctx.db.insert("catalogItems", {
        organizationId: s.organizationId, ...normalizeProduct({ ...base, code: "D" }), visibility: "admins", scopeKey: "team", createdAt: 1, updatedAt: 1,
      });
    });
    const preview = await t.mutation(internal.opsCatalog.internalBackfillCatalogScope, {});
    expect(preview).toMatchObject({ dryRun: true, wouldWrite: 4, written: 0, scheduledNext: false });
    expect((await items()).filter((i) => i.scopeKey).map((i) => i.code)).toEqual(["D"]);

    await t.mutation(internal.opsCatalog.internalBackfillCatalogScope, { dryRun: false, pageSize: 2 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const after = await items();
    expect(after.map((i) => [i.code, i.visibility, i.scopeKey, i.updatedAt])).toEqual([
      ["A", "team", "team", 1], ["B", "team", "team", 1], ["C", "team", "team", 1], ["D", "admins", "admins", 1],
    ]);
    expect(await t.mutation(internal.opsCatalog.internalBackfillCatalogScope, {})).toMatchObject({ wouldWrite: 0 });
  });
});

const insertFlag = (organizationId: Id<"organizations">, itemId: Id<"catalogItems">, createdBy: Id<"teamMembers">) =>
  t.run((ctx) => ctx.db.insert("catalogItemFlags", { organizationId, itemId, reason: "price", status: "open", createdBy, createdAt: 1 }));

describe("tabelas novas registradas", () => {
  test("definições de campo no backup; sinalizações fora", () => {
    expect(BACKUP_TABLES).toContain("catalogFieldDefs");
    expect(BACKUP_TABLES).not.toContain("catalogItemFlags");
    expect(EXCLUDED_BACKUP_TABLES).toEqual(expect.arrayContaining(["catalogItemFlags", "catalogWords", "catalogTotals", "catalogFacets"]));
  });

  test("excluir o item (um, em massa, desfazer importação) leva só as sinalizações dele", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const create = (code: string) => s.admin.mutation(api.catalog.createProduct, { ...org, product: { ...base, code } });
    const [one, many, kept] = [await create("A"), await create("B"), await create("K")];
    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, org);
    await s.admin.mutation(api.catalog.importProducts, { ...org, dryRun: false, runId, products: [{ code: "I", name: "I", priceCents: 1 }] });
    const imported = (await items()).find((i) => i.code === "I")!._id;
    for (const id of [one, many, imported, kept]) await insertFlag(s.organizationId, id, s.memberId);

    await s.admin.mutation(api.catalog.removeProduct, { ...org, productId: one });
    await s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [many], change: { kind: "delete" } });
    await s.admin.mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    expect((await items()).map((i) => i._id)).toEqual([kept]);
    const flags = await t.run((ctx) => ctx.db.query("catalogItemFlags").collect());
    expect(flags.map((f) => f.itemId)).toEqual([kept]);
  });
});

describe("purga de vínculo criado por engano (opsMemberPurge)", () => {
  test("dono de item ou autor de sinalização é rastro: recusa", async () => {
    const s = await seed();
    const itemId = await s.admin.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: base });
    const ghost = await t.run((ctx) =>
      ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name: "Engano", role: "agent", type: "human", status: "inactive", removedAt: Date.now(), createdAt: 1, updatedAt: 1,
      }),
    );
    const purge = () =>
      t.mutation(internal.opsMemberPurge.internalPurgeMistakenMember, { organizationId: s.organizationId, teamMemberId: ghost });
    expect(await purge()).toMatchObject({ ok: true, blocking: [] });
    await t.run((ctx) => ctx.db.patch(itemId, { ownerMemberId: ghost }));
    expect(await purge()).toMatchObject({ ok: false, blocking: [{ table: "catalogItems", count: 1 }] });
    await t.run((ctx) => ctx.db.patch(itemId, { ownerMemberId: undefined }));
    await insertFlag(s.organizationId, itemId, ghost);
    expect(await purge()).toMatchObject({ ok: false, blocking: [{ table: "catalogItemFlags", count: 1 }] });
  });
});

describe("purga da organização", () => {
  const DEPLOY = "test-deploy-123";
  afterEach(() => void vi.unstubAllEnvs());

  test("apaga definições de campo, sinalizações e vocabulário só da organização purgada", async () => {
    vi.stubEnv("CONVEX_SITE_URL", `https://${DEPLOY}.convex.site`);
    vi.stubEnv("OPS_PURGE_PROTECTED_SLUGS", "protegida");
    const [target, other] = [await seed("alvo"), await seed("vizinha")];
    for (const s of [target, other]) {
      const itemId = await s.admin.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: base });
      await insertFlag(s.organizationId, itemId, s.memberId);
      await t.run((ctx) =>
        ctx.db.insert("catalogFieldDefs", {
          organizationId: s.organizationId, key: "quartos", label: "Quartos", type: "number", order: 0, createdAt: 1, updatedAt: 1,
        }),
      );
    }
    await t.run((ctx) => ctx.db.patch(target.organizationId, { billing: { status: "read_only", plan: "essencial", updatedAt: 1 } }));
    await t.mutation(internal.opsPurge.internalPurgeOneOrganization, {
      organizationId: target.organizationId, confirmSlug: "alvo", confirmDeployment: DEPLOY, dryRun: false,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run(async (ctx) => [
      ...(await ctx.db.query("catalogItems").collect()),
      ...(await ctx.db.query("catalogItemFlags").collect()),
      ...(await ctx.db.query("catalogFieldDefs").collect()),
    ]);
    expect(left.map((d) => d.organizationId)).toEqual([other.organizationId, other.organizationId, other.organizationId]);
    const derived = await t.run(async (ctx) => [...(await ctx.db.query("catalogWords").collect()), ...(await ctx.db.query("catalogTotals").collect()), ...(await ctx.db.query("catalogFacets").collect())]);
    expect(derived.length).toBeGreaterThan(0);
    expect(new Set(derived.map((d) => d.organizationId))).toEqual(new Set([other.organizationId]));
  });
});

describe("settings.catalog", () => {
  test("updateOrganization recusa gravar e preserva o que existe", async () => {
    const s = await seed();
    const catalog = { released: true, extensions: { shop: true } };
    const settings = { timezone: "America/Bahia", currency: "BRL" };
    await expect(
      s.admin.mutation(api.organizations.updateOrganization, { organizationId: s.organizationId, settings: { ...settings, catalog } as never }),
    ).rejects.toThrow();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, catalog } });
    });
    await s.admin.mutation(api.organizations.updateOrganization, { organizationId: s.organizationId, settings });
    await s.admin.mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: { catalog: false } });
    const org = await t.run((ctx) => ctx.db.get(s.organizationId));
    expect(org?.settings).toMatchObject({ timezone: "America/Bahia", catalog });
  });
});

describe("disponibilidade reservado", () => {
  test("planilha lê, o atendente informa e o pedido não aceita", () => {
    expect(parseAvailability("Reservado")).toBe("reserved");
    const product = normalizeProduct({ ...base, availability: "reserved" });
    const session = createCatalogSession();
    expect(viewForModel(session, [product])[0].situacao).toBe("reservado");
    const order = composeOrder(session, [{ product, quantity: 1 }]);
    expect(order).toEqual({ ok: false, problems: [expect.stringContaining("Sala Comercial (reservado)")] });
  });
});
