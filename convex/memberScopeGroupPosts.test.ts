/// <reference types="vite/client" />
/**
 * Carteira por responsável — publicações programadas em grupo. A sala é do número de A: B (dono de
 * outro número) não lista, não abre, não vê o histórico e não age na publicação; A, admin e gerente
 * sim; módulo desligado = B vê o mesmo que o admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "./_generated/api";
import schema from "./schema";
import { resolvePermissions } from "./lib/permissions";
import { insertFileRow } from "./lib/storageUsage";
import { seedMatrix, asMember, type T } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 24 * 60 * 60 * 1000;

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function setup(moduleOn = true) {
  const s = await seedMatrix(t, { moduleOn });
  await t.run(async (ctx) => {
    await ctx.db.patch(s.chA, { bridgeGroupsEnabled: true });
  });
  const postId = await asMember(t, s.admin).mutation(api.groupPosts.create, {
    organizationId: s.organizationId,
    name: "PUBLICACAO-DO-A",
    groupChatIds: [s.groupChatId],
    schedule: { timezone: "America/Sao_Paulo", times: ["12:00"], days: [1, 2, 3, 4, 5, 6, 7], endAt: Date.now() + 3 * DAY } as never,
    content: { kind: "library", library: { items: [{ text: "TEXTO-SEGREDO-DO-A" }], order: "sequential" } } as never,
  });
  return { s, postId };
}

describe("publicações em grupo e a carteira", () => {
  test("B não lista, não abre e não vê histórico; A e admin veem", async () => {
    const { s, postId } = await setup();
    const asB = asMember(t, s.B);
    const listB = await asB.query(api.groupPosts.list, { organizationId: s.organizationId });
    expect(JSON.stringify(listB)).not.toContain("PUBLICACAO-DO-A");
    expect(JSON.stringify(listB)).not.toContain("GRUPO-SEGREDO-DO-A");
    expect(await asB.query(api.groupPosts.get, { groupPostId: postId })).toBeNull();
    expect(await asB.query(api.groupPosts.getHistory, { groupPostId: postId })).toEqual([]);

    for (const who of [s.A, s.admin, s.manager]) {
      const list = await asMember(t, who).query(api.groupPosts.list, { organizationId: s.organizationId });
      expect(JSON.stringify(list)).toContain("PUBLICACAO-DO-A");
      expect(await asMember(t, who).query(api.groupPosts.get, { groupPostId: postId })).not.toBeNull();
    }
  });

  test("B não age na publicação do A (mesmo erro da inexistente) e nada é escrito", async () => {
    const { s, postId } = await setup();
    // B2 tem settings:manage explícito mas continua restrito; damos campaigns:full aos dois.
    await t.run(async (ctx) => {
      for (const m of [s.B, s.B2]) {
        const doc = await ctx.db.get(m.memberId);
        await ctx.db.patch(m.memberId, {
          permissions: { ...resolvePermissions(doc!.role, doc!.permissions), campaigns: "full" } as never,
        });
      }
    });
    const before = await t.run(async (ctx) => await ctx.db.get(postId));
    for (const m of [s.B, s.B2]) {
      const as = asMember(t, m);
      await expect(as.mutation(api.groupPosts.update, { groupPostId: postId, name: "x" })).rejects.toThrow("Publicação não encontrada");
      await expect(as.mutation(api.groupPosts.activate, { groupPostId: postId })).rejects.toThrow("Publicação não encontrada");
      await expect(as.mutation(api.groupPosts.end, { groupPostId: postId })).rejects.toThrow("Publicação não encontrada");
      await expect(as.mutation(api.groupPosts.remove, { groupPostId: postId })).rejects.toThrow("Publicação não encontrada");
      await expect(
        as.mutation(api.groupPosts.create, {
          organizationId: s.organizationId,
          name: "invasora",
          groupChatIds: [s.groupChatId],
          schedule: { timezone: "America/Sao_Paulo", times: ["12:00"], days: [1], endAt: Date.now() + DAY } as never,
          content: { kind: "library", library: { items: [{ text: "oi" }], order: "sequential" } } as never,
        }),
      ).rejects.toThrow("Grupo não encontrado");
    }
    expect(await t.run(async (ctx) => await ctx.db.get(postId))).toEqual(before);
  });

  test("módulo desligado: B vê o mesmo que o admin", async () => {
    const { s, postId } = await setup(false);
    const asB = asMember(t, s.B);
    expect(await asB.query(api.groupPosts.list, { organizationId: s.organizationId })).toEqual(
      await asMember(t, s.admin).query(api.groupPosts.list, { organizationId: s.organizationId }),
    );
    expect(await asB.query(api.groupPosts.get, { groupPostId: postId })).not.toBeNull();
  });
  test("biblioteca: dono do número só usa arquivo que subiu ou de conversa dele; admin usa qualquer um", async () => {
    const { s, postId } = await setup();
    // A é dono do número da sala (restrito); damos campaigns:full para ele publicar.
    await t.run(async (ctx) => {
      const doc = await ctx.db.get(s.A.memberId);
      await ctx.db.patch(s.A.memberId, {
        permissions: { ...resolvePermissions(doc!.role, doc!.permissions), campaigns: "full" } as never,
      });
    });
    const asA = asMember(t, s.A);
    const foreignFile = s.tB.fileId; // anexo de uma conversa do número do colega B
    const ownConversationFile = s.tA.fileId; // anexo de conversa da própria carteira
    const uploaded = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"], { type: "image/jpeg" }));
      return await insertFileRow(ctx, {
        organizationId: s.organizationId, storageId, name: "meu.jpg", mimeType: "image/jpeg", size: 1,
        fileType: "other", uploadedBy: s.A.memberId, createdAt: Date.now(),
      } as never);
    });
    const contentWith = (fileId: typeof foreignFile) =>
      ({ kind: "library", library: { items: [{ text: "oi", attachmentFileIds: [fileId] }], order: "sequential" } }) as never;
    const createWith = (who: typeof asA, fileId: typeof foreignFile) =>
      who.mutation(api.groupPosts.create, {
        organizationId: s.organizationId,
        name: "com arquivo",
        groupChatIds: [s.groupChatId],
        schedule: { timezone: "America/Sao_Paulo", times: ["12:00"], days: [1, 2, 3, 4, 5, 6, 7], endAt: Date.now() + 3 * DAY } as never,
        content: contentWith(fileId),
      });

    // Restrito + arquivo do colega: recusado em create e em update (nada escrito).
    await expect(createWith(asA, foreignFile)).rejects.toThrow("Anexo inválido para esta organização");
    const before = await t.run(async (ctx) => await ctx.db.get(postId));
    await expect(
      asA.mutation(api.groupPosts.update, { groupPostId: postId, content: contentWith(foreignFile) }),
    ).rejects.toThrow("Anexo inválido para esta organização");
    expect(await t.run(async (ctx) => await ctx.db.get(postId))).toEqual(before);

    // Restrito + arquivo que subiu ou anexo de conversa da carteira dele: aceito.
    await createWith(asA, uploaded);
    await createWith(asA, ownConversationFile);
    await asA.mutation(api.groupPosts.update, { groupPostId: postId, content: contentWith(uploaded) });
    const updated = await t.run(async (ctx) => await ctx.db.get(postId));
    expect(JSON.stringify(updated?.content)).toContain(uploaded);

    // Admin com o arquivo do colega: aceito (sem mudança).
    const asAdmin = asMember(t, s.admin);
    await createWith(asAdmin, foreignFile);
    await asAdmin.mutation(api.groupPosts.update, { groupPostId: postId, content: contentWith(foreignFile) });
  });
});
