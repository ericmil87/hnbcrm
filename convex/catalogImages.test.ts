/// <reference types="vite/client" />
/** Fotos do catálogo: envio pela tela, ligação com o produto e apagamento. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { LOOSE_UPLOAD_MS } from "./catalogCleanup";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function seed(t: TestConvex<typeof schema>, slug: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, createdAt: now, updatedAt: now,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@${slug}.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return userId;
    };
    return { organizationId, admin: await member("admin"), agent: await member("agent") };
  });
}

const as = (t: TestConvex<typeof schema>, userId: string) => t.withIdentity({ subject: `${userId}|s1` });

/** PNG 1x1 de verdade (o conteúdo da foto é conferido depois do envio); o sufixo deixa cada envio diferente. */
const PNG = Uint8Array.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082".match(/../g)!,
  (byte) => parseInt(byte, 16),
);
// Conteúdo diferente a cada envio: o `convex-test` deriva o endereço do conteúdo.
let sent = 0;
async function store(t: TestConvex<typeof schema>) {
  const bytes = new Uint8Array([...PNG, ++sent]);
  return await t.run((ctx) => ctx.storage.store(new Blob([bytes], { type: "image/jpeg" })));
}

async function upload(t: TestConvex<typeof schema>, s: Awaited<ReturnType<typeof seed>>) {
  const storageId = await store(t);
  return await as(t, s.admin).mutation(api.catalog.saveProductImage, { organizationId: s.organizationId, storageId, name: "f.jpg", mimeType: "image/jpeg" });
}

const files = (t: TestConvex<typeof schema>) => t.run((ctx) => ctx.db.query("files").collect());
const base = { code: "A1", name: "Base", priceCents: 1000 };

describe("fotos do catálogo", () => {
  test("só quem gerencia envia; o mesmo arquivo não é registrado duas vezes", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "loja");
    const storageId = await store(t);
    const args = { organizationId: s.organizationId, storageId, name: "f.jpg", mimeType: "image/jpeg" };
    await expect(as(t, s.admin).mutation(api.catalog.saveProductImage, { ...args, mimeType: "text/html" })).rejects.toThrow(/JPG/);
    await expect(as(t, s.agent).mutation(api.catalog.saveProductImage, args)).rejects.toThrow(/não tem permissão/);
    const saved = await as(t, s.admin).mutation(api.catalog.saveProductImage, args);
    expect(saved.url).toMatch(/^https?:/);
    await expect(as(t, s.admin).mutation(api.catalog.saveProductImage, args)).rejects.toThrow(/Foto não encontrada/);
  });

  test("salvar liga a foto; remover da lista e excluir o produto apagam o arquivo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "loja");
    const used = await upload(t, s);
    const second = await upload(t, s);
    const unused = await upload(t, s);
    const id = await as(t, s.admin).mutation(api.catalog.createProduct, {
      organizationId: s.organizationId,
      product: { ...base, imageUrls: [used.url, second.url] },
      uploadedFileIds: [used.fileId, second.fileId, unused.fileId],
    });
    expect((await files(t)).map((f) => f._id).sort()).toEqual([used.fileId, second.fileId].sort());
    await as(t, s.admin).mutation(api.catalog.updateProduct, {
      organizationId: s.organizationId, productId: id, product: { ...base, imageUrls: [second.url] },
    });
    expect((await files(t)).map((f) => f._id)).toEqual([second.fileId]);
    await as(t, s.admin).mutation(api.catalog.bulkUpdateProducts, {
      organizationId: s.organizationId, productIds: [id], change: { kind: "availability", availability: "unavailable" },
    });
    const product = await as(t, s.admin).query(api.catalog.getProduct, { organizationId: s.organizationId, productId: id });
    expect(product?.imageFiles?.map((f) => f.fileId)).toEqual([second.fileId]);
    await as(t, s.admin).mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: id });
    expect(await files(t)).toEqual([]);
  });

  test("reimportar não apaga foto enviada; descartar não apaga foto em uso nem de outra organização", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "loja-a");
    const b = await seed(t, "loja-b");
    const photo = await upload(t, a);
    const loose = await upload(t, a);
    const id = await as(t, a.admin).mutation(api.catalog.createProduct, {
      organizationId: a.organizationId, product: { ...base, imageUrls: [photo.url] }, uploadedFileIds: [photo.fileId],
    });
    await as(t, a.admin).mutation(api.catalog.importProducts, {
      organizationId: a.organizationId, dryRun: false, products: [{ ...base, imageUrls: ["https://x.test/nova.jpg"] }],
    });
    const product = await as(t, a.admin).query(api.catalog.getProduct, { organizationId: a.organizationId, productId: id });
    expect(product?.imageUrls).toEqual([photo.url, "https://x.test/nova.jpg"]);
    await as(t, b.admin).mutation(api.catalog.discardProductImages, { organizationId: b.organizationId, fileIds: [loose.fileId] });
    expect(await files(t)).toHaveLength(2);
    await as(t, a.admin).mutation(api.catalog.discardProductImages, { organizationId: a.organizationId, fileIds: [photo.fileId, loose.fileId] });
    expect((await files(t)).map((f) => f._id as Id<"files">)).toEqual([photo.fileId]);
  });

  test("foto solta de outra pessoa não é ligada nem apagada por quem salva o item", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "loja");
    const theirs = await upload(t, s);
    const colleague = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "colega@loja.test" });
      await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId, name: "Colega", role: "admin", type: "human", status: "active", createdAt: 1, updatedAt: 1,
      });
      return userId;
    });
    const product = { ...base, imageUrls: [theirs.url] };
    const args = { organizationId: s.organizationId, uploadedFileIds: [theirs.fileId] };
    const productId = await as(t, colleague).mutation(api.catalog.createProduct, { ...args, product });
    expect((await t.run((ctx) => ctx.db.get(productId)))?.imageFiles).toBeUndefined();
    await as(t, colleague).mutation(api.catalog.updateProduct, { ...args, productId, product: base });
    const [file] = await files(t);
    expect(file._id).toBe(theirs.fileId);
    expect(file.metadata?.productId).toBeUndefined();
  });

  test("foto apagada pela faxina com a ficha aberta: recusa em vez de gravar o endereço morto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "loja");
    const [kept, gone] = [await upload(t, s), await upload(t, s)];
    await t.run(async (ctx) => {
      const file = (await ctx.db.get(gone.fileId))!;
      await ctx.storage.delete(file.storageId);
      await ctx.db.delete(file._id);
    });
    const me = as(t, s.admin);
    const uploadedFileIds = [kept.fileId, gone.fileId];
    const create = (imageUrls: string[]) =>
      me.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { ...base, imageUrls }, uploadedFileIds });
    await expect(create([kept.url, gone.url])).rejects.toThrow(/Envie de novo/);
    // Tirada da lista antes de salvar, não atrapalha; nem a foto por endereço de fora.
    const productId = await create([kept.url, "https://fotos.test/a.jpg"]);
    const update = (imageUrls: string[]) =>
      me.mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId, product: { ...base, imageUrls }, uploadedFileIds: [gone.fileId] });
    await expect(update([kept.url, gone.url])).rejects.toThrow(/Envie de novo/);
    await update([kept.url]);
    expect((await t.run((ctx) => ctx.db.get(productId)))!.imageUrls).toEqual([kept.url]);
  });

  test("faxina diária: apaga o que ficou solto há mais de 24 h, só com o módulo ligado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, "loja");
    const off = await seed(t, "desligada");
    const [used, loose] = [await upload(t, s), await upload(t, s)];
    await upload(t, off);
    await as(t, s.admin).mutation(api.catalog.createProduct, {
      organizationId: s.organizationId, product: { ...base, imageUrls: [used.url] }, uploadedFileIds: [used.fileId],
    });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(off.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { catalog: false } } });
      // Arquivo "other" que não é do catálogo.
      await ctx.db.insert("files", { organizationId: s.organizationId, storageId: "x", name: "a", mimeType: "text/plain", size: 1, fileType: "other", createdAt: 1 });
    });
    const sweep = async () => {
      const result = await t.mutation(internal.catalogCleanup.internalSweepLooseUploads, {});
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      return result;
    };
    vi.setSystemTime(Date.now() + LOOSE_UPLOAD_MS - 60_000);
    await sweep();
    expect(await files(t)).toHaveLength(4);
    vi.setSystemTime(Date.now() + 120_000);
    const recent = await upload(t, s);
    const args = { organizationId: s.organizationId, since: 0 };
    expect(await t.mutation(internal.catalogCleanup.internalSweepOrgUploads, args)).toMatchObject({ dryRun: true, loose: 1 });
    expect(await files(t)).toHaveLength(5);

    vi.stubEnv("CRONS_DISABLED", "1");
    expect(await sweep()).toMatchObject({ organizations: 0 });
    vi.unstubAllEnvs();
    expect(await sweep()).toMatchObject({ organizations: 2, scheduled: 1 });
    const left = (await files(t)).map((f) => f._id);
    expect(left).toHaveLength(4);
    expect(left).toEqual(expect.arrayContaining([used.fileId, recent.fileId]));
    expect(left).not.toContain(loose.fileId);
  });
});
