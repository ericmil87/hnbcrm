/// <reference types="vite/client" />
/** Aviso `catalog_flag` (sino + Telegram) e devolução das sinalizações de quem sai da equipe. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { flagPeople, notifyFlagAssignee, reassignItemFlags } from "./lib/catalogFlagOps";
import { notificationTargetPath } from "./lib/notificationTargets";
import { resolvePermissions } from "./lib/permissions";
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

async function seed() {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja Aurora",
      slug: "loja-aurora",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } },
      createdAt: now,
      updatedAt: now,
    });
    const person = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name}@aurora.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    return {
      organizationId,
      ana: await person("Ana", "admin"),
      bia: await person("Bia", "agent"),
      caio: await person("Caio", "agent"),
    };
  });
  return {
    ...s,
    admin: t.withIdentity({ subject: `${s.ana.userId}|s1` }),
    agent: t.withIdentity({ subject: `${s.bia.userId}|s2` }),
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;

const item = (s: Seed, extra: Partial<Doc<"catalogItems">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("catalogItems", {
      organizationId: s.organizationId, code: "A1", name: "Sala Ipê", aliases: [], priceCents: 123_400,
      availability: "available", visible: true, imageUrls: [], tags: [], attributes: [], variants: [],
      sortName: "A1", searchText: "a1", visibility: "team", scopeKey: "team", createdAt: 1, updatedAt: 1, ...extra,
    }),
  );
const notices = () =>
  t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.type === "catalog_flag"));
const flag = (s: Seed, itemId: Id<"catalogItems">) =>
  s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price", note: "era R$ 1.000" });
const patchMember = (id: Id<"teamMembers">, patch: Partial<Doc<"teamMembers">>) => t.run((ctx) => ctx.db.patch(id, patch));

describe("aviso de item sinalizado", () => {
  test("vai ao responsável, com o nome do item e o motivo, sem preço, observação nem e-mail", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await flag(s, itemId);
    const rows = await notices();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      memberId: s.caio.memberId,
      actorId: s.bia.memberId,
      title: "Bia sinalizou Sala Ipê",
      body: "Conferir o preço",
      data: { itemId, flagId },
    });
    expect(notificationTargetPath("catalog_flag", { data: rows[0].data })).toBe(`/app/catalogo?item=${encodeURIComponent(itemId)}`);
    expect(notificationTargetPath("catalog_flag", { data: {} })).toBe("/app/catalogo");
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map((j) => j.name).filter((n) => /email|push/i.test(n))).toEqual([]);
  });

  test("sem responsável, vai à gestão; resolver marca como resolvido", async () => {
    const s = await seed();
    const { flagId } = await flag(s, await item(s));
    expect((await notices()).map((n) => n.memberId)).toEqual([s.ana.memberId]);
    await s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" });
    const [row] = await notices();
    expect(row.readAt).toBeDefined();
    expect(row.data?.resolvedReason).toBe("catalog_flag_resolved");
  });

  test("preferência desligada: nada é gravado", async () => {
    const s = await seed();
    await s.admin.mutation(api.notificationPreferences.updateMyPreferences, { organizationId: s.organizationId });
    await t.run(async (ctx) => {
      const prefs = (await ctx.db.query("notificationPreferences").first())!;
      await ctx.db.patch(prefs._id, { catalogFlag: false });
    });
    await flag(s, await item(s));
    expect(await notices()).toEqual([]);
  });

  test("quem sinaliza o próprio item não é avisado", async () => {
    const s = await seed();
    await flag(s, await item(s, { ownerMemberId: s.bia.memberId }));
    expect(await notices()).toEqual([]);
  });

  test.each([
    ["removido", { removedAt: 1, status: "inactive" as const }],
    ["membro IA", { type: "ai" as const, role: "ai" as const }],
    ["sem permissão de catálogo", { permissions: { ...resolvePermissions("agent"), catalog: "none" as const } }],
  ])("responsável %s não é avisado", async (_label, patch) => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await flag(s, itemId);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("notifications").collect()) await ctx.db.delete(row._id);
    });
    await patchMember(s.caio.memberId, patch);
    await t.run(async (ctx) => {
      await ctx.db.patch(flagId, { assignedTo: s.caio.memberId });
      await notifyFlagAssignee(ctx, (await ctx.db.get(flagId))!);
    });
    expect(await notices()).toEqual([]);
  });

  test("quem não vê o item não é avisado", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await flag(s, itemId);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("notifications").collect()) await ctx.db.delete(row._id);
      // O item passou à gestão e a outro dono; a sinalização ainda não foi reatribuída.
      await ctx.db.patch(itemId, { visibility: "admins", scopeKey: "admins", ownerMemberId: s.ana.memberId });
      await notifyFlagAssignee(ctx, (await ctx.db.get(flagId))!);
    });
    expect(await notices()).toEqual([]);
  });

  test("módulo desligado: nenhum aviso", async () => {
    const s = await seed();
    const { flagId } = await flag(s, await item(s));
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("notifications").collect()) await ctx.db.delete(row._id);
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { catalog: false } } });
      expect(await notifyFlagAssignee(ctx, (await ctx.db.get(flagId))!)).toEqual([]);
    });
    expect(await notices()).toEqual([]);
  });
});

describe("o aviso acompanha quem vê o item", () => {
  const unread = async () => (await notices()).filter((n) => n.readAt === undefined).map((n) => n.memberId);
  const scope = (s: Seed, itemId: Id<"catalogItems">, change: { ownerMemberId?: Id<"teamMembers"> | null; visibility?: "team" | "admins" }) =>
    s.admin.mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [itemId], change: { kind: "scope", ...change } });

  test("dono e visibilidade mudam: some de quem deixou de ver e vai ao novo responsável", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await flag(s, itemId);
    expect(await unread()).toEqual([s.caio.memberId]);
    await scope(s, itemId, { ownerMemberId: s.ana.memberId, visibility: "admins" });
    expect(await unread()).toEqual([s.ana.memberId]);
    // Apagado, não só lido: a lista completa do sino mostraria o nome do item.
    expect((await notices()).map((n) => n.memberId)).toEqual([s.ana.memberId]);
  });

  test("só a visibilidade muda, sem trocar o responsável: some de quem edita tudo fora da gestão, fica com a gestão", async () => {
    const s = await seed();
    await patchMember(s.caio.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "edit_all" } });
    const itemId = await item(s);
    await flag(s, itemId);
    expect((await unread()).sort()).toEqual([s.ana.memberId, s.caio.memberId].sort());
    await scope(s, itemId, { visibility: "admins" });
    expect(await unread()).toEqual([s.ana.memberId]);
    expect(await notices()).toHaveLength(1);
  });

  test("em massa: cada membro e a organização são lidos uma vez, não uma por aviso", async () => {
    const s = await seed();
    await patchMember(s.caio.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "edit_all" } });
    const ids: Id<"catalogItems">[] = [];
    for (let i = 0; i < 4; i++) {
      const itemId = await item(s, { code: `A${i}` });
      for (const reason of ["price", "photo"] as const) await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason });
      ids.push(itemId);
    }
    const reads = new Map<string, number>();
    await t.run(async (ctx) => {
      for (const id of ids) await ctx.db.patch(id, { visibility: "admins", scopeKey: "admins" });
      const db = new Proxy(ctx.db, {
        get: (target, name) =>
          name === "get"
            ? async (id: string) => {
                reads.set(id, (reads.get(id) ?? 0) + 1);
                return await target.get(id as Id<"teamMembers">);
              }
            : Reflect.get(target, name),
      });
      const counted = { ...ctx, db } as unknown as MutationCtx;
      const people = flagPeople(counted, s.organizationId);
      for (const id of ids) await reassignItemFlags(counted, id, people);
    });
    expect([reads.get(s.ana.memberId), reads.get(s.caio.memberId), reads.get(s.organizationId)]).toEqual([1, 1, 1]);
    // Oito avisos de cada um: os da gestão ficam, os de quem deixou de ver saem.
    expect(await unread()).toEqual(Array(8).fill(s.ana.memberId));
  });

  test("excluir o item limpa o aviso de todos", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await flag(s, itemId);
    await s.admin.mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: itemId });
    expect(await unread()).toEqual([]);
    expect((await notices())[0].data?.resolvedReason).toBe("catalog_item_deleted");
  });

  test("resolver limpa também o de quem recebeu antes e hoje não seria destinatário", async () => {
    const s = await seed();
    await patchMember(s.caio.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "edit_all" } });
    const { flagId } = await flag(s, await item(s));
    await patchMember(s.caio.memberId, { permissions: undefined });
    await s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" });
    expect(await unread()).toEqual([]);
    expect(await notices()).toHaveLength(2);
  });

  test("a sinalização guarda quem foi avisado, no máximo 10, e acompanha a troca de dono", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        const userId = await ctx.db.insert("users", { email: `g${i}@aurora.test` });
        await ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, userId, name: `G${i}`, role: "admin", type: "human", status: "active", createdAt: 1, updatedAt: 1,
        });
      }
    });
    const itemId = await item(s);
    const { flagId } = await flag(s, itemId);
    const told = async () => (await t.run((ctx) => ctx.db.get(flagId)))!.notifiedMemberIds!;
    expect(await told()).toHaveLength(10);
    await scope(s, itemId, { ownerMemberId: s.caio.memberId });
    expect((await told())[0]).toBe(s.caio.memberId);
    expect(await told()).toHaveLength(10);
    // Quem saiu da lista também saiu do sino: ninguém fica com um aviso que ninguém limparia.
    expect((await unread()).sort()).toEqual([...(await told())].sort());
    await s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" });
    expect(await unread()).toEqual([]);
  });

  test.each(["resolver", "excluir"])("sinalização antiga, sem a lista: %s limpa o do destinatário atual", async (how) => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await flag(s, itemId);
    await t.run((ctx) => ctx.db.patch(flagId, { notifiedMemberIds: undefined }));
    if (how === "resolver") await s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" });
    else await s.admin.mutation(api.catalog.removeProduct, { organizationId: s.organizationId, productId: itemId });
    expect(await unread()).toEqual([]);
  });
});

describe("remover membro", () => {
  test.each([
    [true, false],
    [false, true],
  ])("módulo ligado = %s: responsável mantido = %s", async (on, kept) => {
    const s = await seed();
    const { flagId } = await flag(s, await item(s, { ownerMemberId: s.caio.memberId }));
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { catalog: on } } });
    });
    await s.admin.mutation(api.teamMembers.removeTeamMember, { teamMemberId: s.caio.memberId });
    const row = (await t.run((ctx) => ctx.db.get(flagId)))!;
    expect(row.status).toBe("open");
    expect(row.assignedTo).toBe(kept ? s.caio.memberId : undefined);
  });
});
