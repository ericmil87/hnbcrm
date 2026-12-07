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
});
