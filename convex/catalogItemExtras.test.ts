// @vitest-environment node
/// <reference types="vite/client" />
/** Cadastro completo: quantidade, observação, link e anexos em `createProduct`/`updateProduct`. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { NOTE_TOO_LONG, QUANTITY_INVALID } from "./lib/catalogAvailabilityOps";
import { ATTACHMENT_NOT_FOUND, ATTACHMENT_REPEATED, ATTACHMENTS_LIMIT, LINK_INVALID, LINK_TOO_LONG } from "./lib/catalogItemExtras";
import type { Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

async function seed(slug = "loja") {
  const ids = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true }, catalog: { memberItems: { enabled: true, allowTeam: true, allowAdmins: true } } }, ...at,
    });
    const member = async (name: string, role: Role) => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: "human", status: "active", ...at });
      return userId;
    };
    return { organizationId, chefe: await member("Chefe", "admin"), ana: await member("Ana", "agent"), bia: await member("Bia", "agent") };
  });
  const as = (userId: string) => t.withIdentity({ subject: `${userId}|s1` });
  return { organizationId: ids.organizationId, chefe: as(ids.chefe), ana: as(ids.ana), bia: as(ids.bia) };
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Person = Seed["chefe"];

const base = { code: "A1", name: "Sala", priceCents: 1000 };
const read = (id: Id<"catalogItems">) => t.run((ctx) => ctx.db.get(id));
const files = () => t.run((ctx) => ctx.db.query("files").collect());
let sent = 0;
async function upload(s: Seed, who: Person, name = "planta.pdf", type = "application/pdf") {
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array([++sent, 7])], { type })));
  return await who.mutation(api.catalog.saveItemAttachment, { organizationId: s.organizationId, storageId, name, mimeType: type });
}
const create = (s: Seed, who: Person, args: Record<string, unknown> = {}, product: Record<string, unknown> = {}) =>
  who.mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { ...base, ...product }, ...args } as never) as Promise<Id<"catalogItems">>;
const update = (s: Seed, who: Person, productId: Id<"catalogItems">, args: Record<string, unknown> = {}, product: Record<string, unknown> = {}) =>
  who.mutation(api.catalog.updateProduct, { organizationId: s.organizationId, productId, product: { ...base, ...product }, ...args } as never);

/** PNG 1x1 de verdade (o conteúdo da foto é conferido depois do envio). */
const PNG = Uint8Array.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082".match(/../g)!,
  (byte) => parseInt(byte, 16),
);

describe("quantidade, observação e link", () => {
  test("cadastra; ausente no salvamento mantém; null e texto vazio tiram", async () => {
    const s = await seed();
    const id = await create(s, s.chefe, { quantity: 3, availabilityNote: "  até   sexta ", link: " https://exemplo.test/a1 " });
    expect(await read(id)).toMatchObject({ quantity: 3, availabilityNote: "até sexta", link: "https://exemplo.test/a1", availability: "available" });
    await update(s, s.chefe, id, {}, { name: "Sala 2" });
    expect(await read(id)).toMatchObject({ name: "Sala 2", quantity: 3, availabilityNote: "até sexta", link: "https://exemplo.test/a1" });
    await update(s, s.chefe, id, { quantity: null, availabilityNote: "", link: "" });
    const after = await read(id);
    for (const key of ["quantity", "availabilityNote", "link"]) expect(after, key).not.toHaveProperty(key);
  });

  test("quantidade 0 deixa indisponível, no cadastro e na edição, e entra uma vez no histórico da ficha", async () => {
    const s = await seed();
    expect(await read(await create(s, s.chefe, { quantity: 0 }))).toMatchObject({ quantity: 0, availability: "unavailable" });
    const id = await create(s, s.chefe, { quantity: 2 }, { code: "B1" });
    await update(s, s.chefe, id, { quantity: 0 }, { code: "B1", availability: "available" });
    expect(await read(id)).toMatchObject({ quantity: 0, availability: "unavailable" });
    const history = await s.chefe.query(api.catalogAvailability.listAvailabilityHistory, { itemId: id });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ from: { availability: "available", quantity: 2 }, to: { availability: "unavailable", quantity: 0 } });
  });

  test.each([
    [{ quantity: -1 }, QUANTITY_INVALID], [{ quantity: 1.5 }, QUANTITY_INVALID], [{ quantity: 1_000_000 }, QUANTITY_INVALID], [{ quantity: NaN }, QUANTITY_INVALID],
    [{ availabilityNote: "x".repeat(201) }, NOTE_TOO_LONG],
    [{ link: "http://exemplo.test" }, LINK_INVALID], [{ link: "javascript:alert(1)" }, LINK_INVALID], [{ link: "https://" }, LINK_INVALID],
    [{ link: "https://banco.test@golpe.test/x" }, LINK_INVALID], [{ link: "https://a b.test" }, LINK_INVALID], [{ link: `https://x.test/${"a".repeat(2000)}` }, LINK_TOO_LONG],
  ])("recusa %j", async (args, message) => {
    const s = await seed();
    await expect(create(s, s.chefe, args)).rejects.toThrow(message);
    const id = await create(s, s.chefe);
    await expect(update(s, s.chefe, id, args)).rejects.toThrow(message);
  });
});

describe("anexos", () => {
  test("salvar prende os arquivos; sair da lista e excluir o item apagam", async () => {
    const s = await seed();
    const [a, b] = [await upload(s, s.ana), await upload(s, s.ana, "tabela.csv", "text/csv")];
    expect(a).toMatchObject({ name: "planta.pdf", mimeType: "application/pdf", size: 2 });
    const id = await create(s, s.ana, { attachments: [{ fileId: b.fileId, name: " Tabela de preços " }, { fileId: a.fileId }] });
    expect((await read(id))!.attachments).toEqual([
      { fileId: b.fileId, name: "Tabela de preços", mimeType: "text/csv", size: 2 },
      { fileId: a.fileId, name: "planta.pdf", mimeType: "application/pdf", size: 2 },
    ]);
    const shown = await s.bia.query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: id, now: Date.UTC(2026, 1, 1) });
    expect(shown!.attachments.map((x) => [x.name, typeof x.url])).toEqual([["Tabela de preços", "string"], ["planta.pdf", "string"]]);
    // Preso ao item, "descartar" não apaga.
    await s.ana.mutation(api.catalog.discardProductImages, { organizationId: s.organizationId, fileIds: [a.fileId] });
    expect(await files()).toHaveLength(2);
    await update(s, s.ana, id, {}, { name: "Outra" });
    expect((await read(id))!.attachments).toHaveLength(2);
    await update(s, s.ana, id, { attachments: [{ fileId: a.fileId }] });
    expect((await files()).map((f) => f._id)).toEqual([a.fileId]);
    await s.ana.mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: id });
    expect(await files()).toEqual([]);
    const logs = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(logs.find((l) => l.changes?.before?.attachments)?.changes).toMatchObject({ before: { attachments: ["Tabela de preços", "planta.pdf"] }, after: { attachments: ["planta.pdf"] } });
  });

  test("arquivo de outra pessoa, de outro item, foto ou inexistente: a mesma recusa, e nada se perde", async () => {
    const s = await seed();
    const mine = await upload(s, s.ana);
    await expect(create(s, s.bia, { attachments: [{ fileId: mine.fileId }] })).rejects.toThrow(ATTACHMENT_NOT_FOUND);
    await create(s, s.ana, { attachments: [{ fileId: mine.fileId }] });
    await expect(create(s, s.ana, { attachments: [{ fileId: mine.fileId }] }, { code: "B1" })).rejects.toThrow(ATTACHMENT_NOT_FOUND);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([PNG], { type: "image/png" })));
    const photo = await s.ana.mutation(api.catalog.saveProductImage, { organizationId: s.organizationId, storageId, name: "f.png", mimeType: "image/png" });
    await expect(create(s, s.ana, { attachments: [{ fileId: photo.fileId }] }, { code: "B1" })).rejects.toThrow(ATTACHMENT_NOT_FOUND);
    expect(await files()).toHaveLength(2);
    const other = await seed("outra");
    const foreign = await upload(other, other.chefe);
    await expect(create(s, s.chefe, { attachments: [{ fileId: foreign.fileId }] }, { code: "B1" })).rejects.toThrow(ATTACHMENT_NOT_FOUND);
  });

  test("teto, repetido, tipo e reuso do mesmo arquivo", async () => {
    const s = await seed();
    const six = [];
    for (let i = 0; i < 6; i++) six.push({ fileId: (await upload(s, s.ana)).fileId });
    await expect(create(s, s.ana, { attachments: six })).rejects.toThrow(ATTACHMENTS_LIMIT);
    await expect(create(s, s.ana, { attachments: [six[0], six[0]] })).rejects.toThrow(ATTACHMENT_REPEATED);
    await create(s, s.ana, { attachments: six.slice(0, 5) });
    await expect(upload(s, s.ana, "x.html", "text/html")).rejects.toThrow(/Envie um PDF/);
    await expect(upload(s, s.ana, "x.svg", "image/svg+xml")).rejects.toThrow(/Envie um PDF/);
    const row = (await files())[0];
    await expect(
      s.ana.mutation(api.catalog.saveItemAttachment, { organizationId: s.organizationId, storageId: row.storageId as Id<"_storage">, name: "a", mimeType: "application/pdf" }),
    ).rejects.toThrow(ATTACHMENT_NOT_FOUND);
  });

  test("anexo solto some no descarte de quem enviou, não no de outra pessoa; arquivo apagado por fora não trava o salvamento", async () => {
    const s = await seed();
    const loose = await upload(s, s.ana);
    const discard = (who: Person) => who.mutation(api.catalog.discardProductImages, { organizationId: s.organizationId, fileIds: [loose.fileId] });
    await discard(s.bia);
    expect(await files()).toHaveLength(1);
    await discard(s.ana);
    expect(await files()).toHaveLength(0);
    const gone = await upload(s, s.ana);
    const id = await create(s, s.ana, { attachments: [{ fileId: gone.fileId }] });
    await t.run((ctx) => ctx.db.delete(gone.fileId));
    expect((await s.ana.query(api.catalog.getItemDetail, { organizationId: s.organizationId, itemId: id, now: Date.UTC(2026, 1, 1) }))!.attachments[0].url).toBeNull();
    await update(s, s.ana, id, { attachments: [{ fileId: gone.fileId }] });
    expect(await read(id)).not.toHaveProperty("attachments");
  });
});
