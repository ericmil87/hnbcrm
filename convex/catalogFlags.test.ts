/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  FLAG_ALREADY_RESOLVED,
  FLAG_LIMIT,
  FLAG_NOTE_TOO_LONG,
  FLAG_RESOLVE_DENIED,
  flagNotificationKey,
  notifyFlagAssignee,
  reassignItemFlags,
  REQUEUE_BATCH,
  requeueFlagsOfMember,
} from "./lib/catalogFlagOps";
import { ITEM_NOT_FOUND } from "./lib/catalogAccess";
import { MAX_FLAGS_PER_ITEM } from "./lib/catalogTypes";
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

type Role = "admin" | "manager" | "agent";

async function seed(slug = "org-um", module = true) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: slug,
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: module } },
      createdAt: now,
      updatedAt: now,
    });
    const person = async (name: string, role: Role) => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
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
    other: t.withIdentity({ subject: `${s.caio.userId}|s3` }),
  };
}
type Seed = Awaited<ReturnType<typeof seed>>;

let n = 0;
async function item(s: Seed, extra: Partial<Doc<"catalogItems">> = {}) {
  const code = `A${++n}`;
  return await t.run((ctx) =>
    ctx.db.insert("catalogItems", {
      organizationId: s.organizationId, code, name: `Sala ${code}`, aliases: [], priceCents: 1000,
      availability: "available", visible: true, imageUrls: [], tags: [], attributes: [], variants: [],
      sortName: code, searchText: code, visibility: "team", scopeKey: "team", createdAt: 1, updatedAt: 1, ...extra,
    }),
  );
}
const flags = () => t.run((ctx) => ctx.db.query("catalogItemFlags").collect());
const page = { numItems: 20, cursor: null };
const open = (s: Seed, who: Seed["admin"], scope: "mine" | "queue") =>
  who.query(api.catalogFlags.listOpenFlags, { organizationId: s.organizationId, scope, paginationOpts: page });
const count = (s: Seed, who: Seed["admin"]) => who.query(api.catalogFlags.countOpenFlags, { organizationId: s.organizationId });
const recipientsOf = (flagId: Id<"catalogItemFlags">) =>
  t.run(async (ctx) => notifyFlagAssignee(ctx, (await ctx.db.get(flagId))!));

describe("flagItem", () => {
  test("quem não edita sinaliza; sem dono vai para a fila e é auditado", async () => {
    const s = await seed();
    const itemId = await item(s);
    const { flagId, created } = await s.agent.mutation(api.catalogFlags.flagItem, {
      itemId, reason: "price", note: "  valor antigo  ",
    });
    expect(created).toBe(true);
    const [flag] = await flags();
    expect(flag).toMatchObject({ reason: "price", note: "valor antigo", createdBy: s.bia.memberId, status: "open" });
    expect(flag.assignedTo).toBeUndefined();
    const [log] = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(log).toMatchObject({ entityId: itemId, metadata: { change: "flag_created", flagId, reason: "price" } });
    // Quem receberia o aviso: edit_all+, nunca o autor nem o agente comum.
    expect(await recipientsOf(flagId)).toEqual([s.ana.memberId]);
  });

  test("com dono, vai para ele", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "photo" });
    expect((await flags())[0].assignedTo).toBe(s.caio.memberId);
    expect(await recipientsOf(flagId)).toEqual([s.caio.memberId]);
    expect((await open(s, s.other, "mine")).page).toMatchObject([{ itemId, createdByName: "Bia" }]);
    expect((await open(s, s.admin, "queue")).page).toEqual([]);
  });

  test("item de gestão sem dono: só quem vê recebe", async () => {
    const s = await seed();
    const itemId = await item(s, { visibility: "admins", scopeKey: "admins" });
    await expect(s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "info" })).rejects.toThrow(ITEM_NOT_FOUND);
    const { flagId } = await s.admin.mutation(api.catalogFlags.flagItem, { itemId, reason: "info" });
    expect(await recipientsOf(flagId)).toEqual([]);
  });

  test("repetir autor+motivo devolve a mesma; outro motivo cria", async () => {
    const s = await seed();
    const itemId = await item(s);
    const first = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect(await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price", note: "outra" })).toEqual({
      flagId: first.flagId, created: false,
    });
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "photo" });
    await s.other.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect(await flags()).toHaveLength(3);
  });

  test("teto por item: resolvida antiga dá lugar; só abertas recusam", async () => {
    const s = await seed();
    const itemId = await item(s);
    const fill = (status: "open" | "resolved") =>
      t.run(async (ctx) => {
        for (let i = 0; i < MAX_FLAGS_PER_ITEM; i++) {
          await ctx.db.insert("catalogItemFlags", {
            organizationId: s.organizationId, itemId, reason: "other", createdBy: s.caio.memberId, status, createdAt: i,
          });
        }
      });
    await fill("resolved");
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect(await flags()).toHaveLength(MAX_FLAGS_PER_ITEM);

    const fullId = await item(s);
    await t.run(async (ctx) => {
      for (let i = 0; i < MAX_FLAGS_PER_ITEM; i++) {
        await ctx.db.insert("catalogItemFlags", {
          organizationId: s.organizationId, itemId: fullId, reason: "other", createdBy: s.caio.memberId,
          status: "open", createdAt: i,
        });
      }
    });
    await expect(s.agent.mutation(api.catalogFlags.flagItem, { itemId: fullId, reason: "price" })).rejects.toThrow(FLAG_LIMIT);
  });

  test("nota longa, sem permissão de catálogo, outra organização e módulo desligado", async () => {
    const s = await seed();
    const itemId = await item(s);
    await expect(
      s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price", note: "a".repeat(501) }),
    ).rejects.toThrow(FLAG_NOTE_TOO_LONG);

    const other = await seed("org-dois");
    await expect(other.admin.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" })).rejects.toThrow(
      ITEM_NOT_FOUND,
    );

    await t.run(async (ctx) => {
      const member = (await ctx.db.get(s.bia.memberId))!;
      const { resolvePermissions } = await import("./lib/permissions");
      await ctx.db.patch(member._id, { permissions: { ...resolvePermissions("agent"), catalog: "none" } });
    });
    await expect(s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" })).rejects.toThrow(ITEM_NOT_FOUND);
    expect(await s.agent.query(api.catalogFlags.listItemFlags, { itemId })).toEqual([]);

    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(org._id, { settings: { ...org.settings, modules: { catalog: false } } });
    });
    await expect(s.other.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" })).rejects.toThrow(
      "Módulo não habilitado",
    );
    expect(await s.other.query(api.catalogFlags.listItemFlags, { itemId })).toEqual([]);
    expect((await open(s, s.admin, "queue")).page).toEqual([]);
    expect(await count(s, s.admin)).toEqual({ count: 0, capped: false });
  });
});

describe("resolveFlag", () => {
  test("quem edita resolve; quem só vê não; segunda vez recusa", async () => {
    const s = await seed();
    const itemId = await item(s);
    const { flagId } = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    await expect(s.other.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "correct" })).rejects.toThrow(
      FLAG_RESOLVE_DENIED,
    );
    // O autor retira a própria, mas não declara "corrigi".
    await expect(s.agent.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" })).rejects.toThrow(
      FLAG_RESOLVE_DENIED,
    );
    // Aviso do sino desta sinalização (o tipo real ainda não existe): sai como lido pela porta "resolvido".
    const notificationId = await t.run((ctx) =>
      ctx.db.insert("notifications", {
        organizationId: s.organizationId, memberId: s.ana.memberId, type: "task_assigned", title: "x",
        coalesceKey: flagNotificationKey(flagId), createdAt: 1,
      }),
    );
    await s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed", note: "preço novo" });
    expect((await flags())[0]).toMatchObject({ status: "resolved", resolution: "fixed", resolvedBy: s.ana.memberId });
    expect((await t.run((ctx) => ctx.db.get(notificationId)))!.data?.resolvedReason).toBe("catalog_flag_resolved");
    await expect(s.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" })).rejects.toThrow(
      FLAG_ALREADY_RESOLVED,
    );
    const rows = await s.other.query(api.catalogFlags.listItemFlags, { itemId, status: "resolved" });
    expect(rows).toMatchObject([{ resolution: "fixed", resolvedByName: "Ana", canResolve: false, canWithdraw: false }]);
    expect(await s.other.query(api.catalogFlags.listItemFlags, { itemId, status: "open" })).toEqual([]);
  });

  test("autor retira a própria; outra organização não acha", async () => {
    const s = await seed();
    const itemId = await item(s);
    const { flagId } = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    const other = await seed("org-dois");
    await expect(other.admin.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" })).rejects.toThrow(
      ITEM_NOT_FOUND,
    );
    expect(await s.agent.query(api.catalogFlags.listItemFlags, { itemId })).toMatchObject([
      { canResolve: false, canWithdraw: true },
    ]);
    await s.agent.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "correct" });
    expect((await flags())[0].status).toBe("resolved");
  });
});

describe("quem vê e quem resolve", () => {
  test("membro comum não lista, não sinaliza nem resolve em item de gestão de outro", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId, visibility: "admins", scopeKey: "admins" });
    const { flagId } = await s.admin.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect(await s.agent.query(api.catalogFlags.listItemFlags, { itemId })).toEqual([]);
    await expect(s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" })).rejects.toThrow(ITEM_NOT_FOUND);
    // Escondida ou apagada: a mesma resposta.
    const gone = await t.run(async (ctx) => {
      const { _id, _creationTime, ...flag } = (await ctx.db.get(flagId))!;
      const id = await ctx.db.insert("catalogItemFlags", flag);
      await ctx.db.delete(id);
      return id;
    });
    for (const id of [flagId, gone]) {
      await expect(s.agent.mutation(api.catalogFlags.resolveFlag, { flagId: id, resolution: "fixed" })).rejects.toThrow(ITEM_NOT_FOUND);
    }
    expect((await flags())[0].status).toBe("open");
  });

  test("o responsável resolve mesmo sem poder editar; responsável que deixou de ver, não", async () => {
    const s = await seed();
    // `memberItems` desligado: o dono não edita o próprio item.
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const first = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    const second = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "photo" });
    expect((await open(s, s.other, "mine")).page).toMatchObject([{ canResolve: true }, { canResolve: true }]);
    await s.other.mutation(api.catalogFlags.resolveFlag, { flagId: first.flagId, resolution: "fixed" });
    await t.run((ctx) => ctx.db.patch(itemId, { ownerMemberId: s.ana.memberId, visibility: "admins", scopeKey: "admins" }));
    await expect(s.other.mutation(api.catalogFlags.resolveFlag, { flagId: second.flagId, resolution: "fixed" })).rejects.toThrow(ITEM_NOT_FOUND);
  });

  test("quem edita tudo sem ser da gestão: a fila e o contador não contam (nem insinuam) as de item de gestão", async () => {
    const s = await seed();
    const { resolvePermissions } = await import("./lib/permissions");
    await t.run((ctx) => ctx.db.patch(s.bia.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "edit_all" } }));
    const hidden = await item(s, { visibility: "admins", scopeKey: "admins" });
    const shown = await item(s);
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i++) {
        await ctx.db.insert("catalogItemFlags", {
          organizationId: s.organizationId, itemId: hidden, reason: "other", createdBy: s.ana.memberId, itemScopeKey: "admins", status: "open", createdAt: i,
        });
      }
    });
    await s.other.mutation(api.catalogFlags.flagItem, { itemId: shown, reason: "price" });
    // Nem página vazia nem cursor pendente: a primeira página, de uma linha, já é a última.
    const only = await s.agent.query(api.catalogFlags.listOpenFlags, {
      organizationId: s.organizationId, scope: "queue", paginationOpts: { numItems: 2, cursor: null },
    });
    expect(only).toMatchObject({ page: [{ itemId: shown }], isDone: true });
    expect(await count(s, s.agent)).toEqual({ count: 1, capped: false });
    expect(await count(s, s.admin)).toEqual({ count: 99, capped: true });
  });

  test("catalog: none: listas e contador vazios, mesmo sendo o responsável", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    const { flagId } = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    const { resolvePermissions } = await import("./lib/permissions");
    await t.run((ctx) => ctx.db.patch(s.caio.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "none" } }));
    expect((await open(s, s.other, "mine")).page).toEqual([]);
    expect(await count(s, s.other)).toEqual({ count: 0, capped: false });
    await expect(s.other.mutation(api.catalogFlags.resolveFlag, { flagId, resolution: "fixed" })).rejects.toThrow(ITEM_NOT_FOUND);
  });
});

describe("listas, contador e responsável desatualizado", () => {
  test("fila só para edit_all+", async () => {
    const s = await seed();
    const itemId = await item(s);
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect((await open(s, s.admin, "queue")).page).toHaveLength(1);
    expect((await open(s, s.other, "queue")).page).toEqual([]);
    expect(await count(s, s.admin)).toEqual({ count: 1, capped: false });
    expect(await count(s, s.other)).toEqual({ count: 0, capped: false });
  });

  test("item que ficou invisível some da lista e do contador; reassignItemFlags move", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    await t.run((ctx) =>
      ctx.db.patch(itemId, { ownerMemberId: s.bia.memberId, visibility: "admins", scopeKey: "admins" }),
    );
    expect((await open(s, s.other, "mine")).page).toEqual([]);
    expect(await count(s, s.other)).toEqual({ count: 0, capped: false });
    await t.run((ctx) => reassignItemFlags(ctx, itemId));
    expect((await flags())[0].assignedTo).toBe(s.bia.memberId);
    expect((await open(s, s.agent, "mine")).page).toHaveLength(1);
  });

  test("mudar o dono ou a visibilidade (formulário, massa, desfazer) leva as abertas para o novo responsável", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    const assigned = async () => (await flags())[0].assignedTo;
    const product = { name: "Sala", priceCents: 1000 };
    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: itemId, product, ownerMemberId: s.bia.memberId, visibility: "admins" });
    expect(await assigned()).toBe(s.bia.memberId);
    expect((await open(s, s.other, "mine")).page).toEqual([]);

    const runId = await s.admin.mutation(api.catalogImportRuns.startRun, org);
    await s.admin.mutation(api.catalog.bulkUpdateProducts, { ...org, productIds: [itemId], change: { kind: "scope", ownerMemberId: null }, runId });
    expect(await assigned()).toBeUndefined();
    expect((await open(s, s.admin, "queue")).page).toHaveLength(1);
    await s.admin.mutation(api.catalogImportRuns.undoRun, { ...org, runId });
    expect(await assigned()).toBe(s.bia.memberId);
    // Só o preço: ninguém muda.
    await s.admin.mutation(api.catalog.updateProduct, { ...org, productId: itemId, product: { ...product, priceCents: 2 } });
    expect(await assigned()).toBe(s.bia.memberId);
  });

  test("a fila acompanha a visibilidade do item; sinalização antiga sem o escopo só a gestão vê, até a operação acertar", async () => {
    const s = await seed();
    const { resolvePermissions } = await import("./lib/permissions");
    await t.run((ctx) => ctx.db.patch(s.caio.memberId, { permissions: { ...resolvePermissions("agent"), catalog: "edit_all" } }));
    const itemId = await item(s);
    const { flagId } = await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    const queue = async (who: Seed["admin"]) => (await open(s, who, "queue")).page.length;
    const change = (visibility: "team" | "admins") =>
      s.admin.mutation(api.catalog.bulkUpdateProducts, { organizationId: s.organizationId, productIds: [itemId], change: { kind: "scope", visibility } });
    expect([await queue(s.admin), await queue(s.other)]).toEqual([1, 1]);
    await change("admins");
    expect((await flags())[0].itemScopeKey).toBe("admins");
    expect([await queue(s.admin), await queue(s.other)]).toEqual([1, 0]);
    await change("team");
    expect(await queue(s.other)).toBe(1);

    await t.run((ctx) => ctx.db.patch(flagId, { itemScopeKey: undefined }));
    expect([await queue(s.admin), await queue(s.other)]).toEqual([1, 0]);
    expect(await count(s, s.other)).toEqual({ count: 0, capped: false });
    await t.mutation(internal.catalogFlags.internalRequeueOrphanFlags, { dryRun: false });
    expect(await queue(s.other)).toBe(1);
  });

  test("contador com teto", async () => {
    const s = await seed();
    const itemId = await item(s);
    await t.run(async (ctx) => {
      for (let i = 0; i < 101; i++) {
        await ctx.db.insert("catalogItemFlags", {
          organizationId: s.organizationId, itemId, reason: "other", createdBy: s.caio.memberId, status: "open", createdAt: i,
        });
      }
    });
    expect(await count(s, s.admin)).toEqual({ count: 99, capped: true });
  });

  test("membro removido: a operação (dryRun por padrão) e o gancho devolvem para a fila", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    await t.run((ctx) => ctx.db.patch(s.caio.memberId, { status: "inactive", removedAt: Date.now() }));
    const dry = await t.mutation(internal.catalogFlags.internalRequeueOrphanFlags, {});
    expect(dry).toMatchObject({ dryRun: true, scanned: 1, changed: 1, isDone: true });
    expect((await flags())[0].assignedTo).toBe(s.caio.memberId);
    await t.mutation(internal.catalogFlags.internalRequeueOrphanFlags, {
      organizationId: s.organizationId, dryRun: false,
    });
    expect((await flags())[0].assignedTo).toBeUndefined();
    expect((await open(s, s.admin, "queue")).page).toHaveLength(1);
  });

  test("requeueFlagsOfMember", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await s.agent.mutation(api.catalogFlags.flagItem, { itemId, reason: "price" });
    expect(await t.run((ctx) => requeueFlagsOfMember(ctx, s.organizationId, s.caio.memberId))).toBe(1);
    expect((await flags())[0].assignedTo).toBeUndefined();
  });

  test("membro com mais sinalizações que um lote: o resto volta para a fila em seguida", async () => {
    const s = await seed();
    const itemId = await item(s, { ownerMemberId: s.caio.memberId });
    await t.run(async (ctx) => {
      for (let i = 0; i < REQUEUE_BATCH + 3; i++) {
        await ctx.db.insert("catalogItemFlags", {
          organizationId: s.organizationId, itemId, reason: "other", createdBy: s.bia.memberId, assignedTo: s.caio.memberId, status: "open", createdAt: i,
        });
      }
    });
    await s.admin.mutation(api.teamMembers.removeTeamMember, { teamMemberId: s.caio.memberId });
    const assigned = async () => (await flags()).filter((f) => f.assignedTo !== undefined).length;
    expect(await assigned()).toBe(3);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await assigned()).toBe(0);
  });

  test.todo("PENDENTE (tipo `catalog_flag` no schema): notifyFlagAssignee cria o aviso no sino, sem preço");
});
