// @vitest-environment node
/// <reference types="vite/client" />
/** Foto enviada pela tela: o tipo declarado não basta, o conteúdo é conferido logo depois do registro. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import sharp from "sharp";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const s = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, ...at,
    });
    const userId = await ctx.db.insert("users", { email: "chefe@loja.test" });
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "chefe", role: "admin", type: "human", status: "active", ...at });
    return { organizationId, userId };
  });
  const admin = t.withIdentity({ subject: `${s.userId}|s1` });
  const upload = async (content: Uint8Array) => {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(content)], { type: "image/png" })));
    return await admin.mutation(api.catalog.saveProductImage, { organizationId: s.organizationId, storageId, name: "f.png", mimeType: "image/png" });
  };
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const files = () => t.run((ctx) => ctx.db.query("files").collect());
  return { ...s, admin, upload, drain, files };
}

describe("conteúdo da foto enviada pela tela", () => {
  test("texto declarado como imagem é apagado e não entra no item", async () => {
    const s = await setup();
    const fake = await s.upload(new TextEncoder().encode("nao sou imagem"));
    await s.drain();
    expect(await s.files()).toEqual([]);
    await expect(
      s.admin.mutation(api.catalog.createProduct, {
        organizationId: s.organizationId,
        product: { code: "A1", name: "Base", priceCents: 100, imageUrls: [fake.url] },
        uploadedFileIds: [fake.fileId],
      }),
    ).rejects.toThrow("Foto não encontrada. Envie de novo.");
  });

  test("imagem de verdade fica", async () => {
    const s = await setup();
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#336699" } }).png().toBuffer();
    const saved = await s.upload(new Uint8Array(png));
    await s.drain();
    expect((await s.files()).map((f) => f._id)).toEqual([saved.fileId]);
  });
});
