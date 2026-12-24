/// <reference types="vite/client" />
/**
 * Auditoria × catálogo: o registro de um item leva nome, preço e dono, então só chega a quem veria o item, no app e na
 * REST; escondido, ele some sem deixar página curta.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { MAX_ITEMS_CHECKED, MAX_LOGS_READ, takeReadableLogs, type LogPosition } from "./lib/catalogAuditLogs";
import { sha256Hex } from "./lib/auditText";
import { DEFAULT_PERMISSIONS, type Permissions, type Role } from "./lib/permissions";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

type Who = { userId: Id<"users">; memberId: Id<"teamMembers">; key: string };

async function seed(slug = "loja", catalog = true) {
  return await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog }, catalog: { memberItems: { enabled: true, allowAdmins: true, allowTeam: true } } }, ...at,
    });
    const member = async (name: string, role: Role, over: Partial<Permissions> = {}): Promise<Who> => {
      const userId = await ctx.db.insert("users", { email: `${name}@${slug}.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", permissions: { ...DEFAULT_PERMISSIONS[role], ...over }, ...at,
      });
      const key = `chave-${slug}-${name}`;
      await ctx.db.insert("apiKeys", { organizationId, teamMemberId: memberId, name, keyHash: await sha256Hex(key), isActive: true, createdAt: 1 });
      return { userId, memberId, key };
    };
    return {
      organizationId,
      owner: await member("dona", "agent", { auditLogs: "view" }),
      other: await member("colega", "agent", { auditLogs: "view" }),
      none: await member("semcatalogo", "agent", { auditLogs: "view", catalog: "none" }),
      blindManager: await member("gerentesem", "manager", { catalog: "none" }),
      manager: await member("gerente", "manager"),
      admin: await member("chefe", "admin"),
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Page = { logs: { description?: string; entityType: string }[]; nextCursor: string | null; hasMore: boolean };

const as = (who: Who) => t.withIdentity({ subject: `${who.userId}|s1` });
const inApp = (s: Seed, who: Who, over: { entityType?: string; cursor?: string; limit?: number } = {}): Promise<Page> =>
  as(who).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, ...over });
const inRest = async (who: Who): Promise<Page> => {
  const res = await t.fetch("/api/v1/audit-logs", { method: "GET", headers: { "X-API-Key": who.key } });
  expect(res.status).toBe(200);
  return await res.json();
};
const add = (s: Seed, who: Who, name: string, visibility: "team" | "admins") =>
  as(who).mutation(api.catalog.createProduct, { organizationId: s.organizationId, product: { name, priceCents: 98_765 }, visibility });
const lead = (s: Seed, n: number, createdAt = Date.now()) =>
  t.run((ctx) =>
    ctx.db.insert("auditLogs", {
      organizationId: s.organizationId, entityType: "lead", entityId: `l${n}`, action: "update", actorType: "system", description: `Lead ${n}`, severity: "low", createdAt,
    }),
  );

describe("quem lê o registro de um item", () => {
  test("item de gestão: a dona e a gestão; colega, `catalog: none` e gerente sem catálogo, não (app e REST)", async () => {
    const s = await seed();
    await add(s, s.owner, "Sobrado Secreto", "admins");
    await add(s, s.owner, "Casa Aberta", "team");
    await lead(s, 1);
    const cases: [Who, boolean, boolean][] = [
      [s.owner, true, true], [s.manager, true, true], [s.admin, true, true],
      [s.other, false, true], [s.none, false, false], [s.blindManager, false, false],
    ];
    for (const [who, secret, open] of cases) {
      for (const read of [await inApp(s, who), await inRest(who)]) {
        const text = JSON.stringify(read);
        expect([/Secreto/.test(text), /Casa Aberta/.test(text), /Lead 1/.test(text)], who.key).toEqual([secret, open, true]);
      }
      expect(JSON.stringify(await inApp(s, who, { entityType: "catalogItem" })).includes("Secreto"), who.key).toBe(secret);
    }
    expect(await inApp(s, s.none, { entityType: "catalogItem" })).toEqual({ logs: [], nextCursor: null, hasMore: false });
    // Chamada de sistema, sem ator: tudo.
    const system = await t.query(internal.auditLogs.internalGetAuditLogs, { organizationId: s.organizationId });
    expect(JSON.stringify(system)).toContain("Secreto");
  });

  test("a chave rebaixada pesa: administrador com `catalog: none` na chave não lê", async () => {
    const s = await seed();
    await add(s, s.owner, "Sobrado Secreto", "admins");
    const read = await t.query(internal.auditLogs.internalGetAuditLogs, {
      organizationId: s.organizationId, actorMemberId: s.admin.memberId, actorPermissions: { ...DEFAULT_PERMISSIONS.admin, catalog: "none" },
    });
    expect(read.logs).toEqual([]);
    await expect(
      t.query(internal.auditLogs.internalGetAuditLogs, { organizationId: s.organizationId, actorMemberId: s.admin.memberId }),
    ).rejects.toThrow(/actorPermissions/);
  });

  test("item excluído, lote e importação: só a gestão; configuração do catálogo: quem o vê", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const id = await add(s, s.owner, "Casa Aberta", "team");
    await as(s.admin).mutation(api.catalog.removeProduct, { ...org, productId: id });
    await as(s.manager).mutation(api.catalog.importProducts, { ...org, dryRun: false, products: [{ name: "Loft", priceCents: 1 }] });
    await as(s.admin).mutation(api.catalogProfile.saveTrait, { ...org, name: "Vista", values: [{ value: "mar" }], multi: false });
    await as(s.admin).mutation(api.catalogPairings.savePairing, { ...org, trigger: "sobrado", suggestions: [{ kind: "search", term: "tapete" }] });
    const seen = async (who: Who) => (await inApp(s, who)).logs.filter((l) => l.entityType.startsWith("catalog")).length;
    expect(await seen(s.manager)).toBe(5);
    expect(JSON.stringify(await inApp(s, s.owner))).not.toMatch(/Casa Aberta|Importou/);
    expect([await seen(s.owner), await seen(s.other), await seen(s.none), await seen(s.blindManager)]).toEqual([2, 2, 0, 0]);
  });
});

describe("a página não denuncia o que sumiu", () => {
  const noise = async (s: Seed, itemId: Id<"catalogItems">, createdAt: number, count: number) =>
    await t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("auditLogs", {
          organizationId: s.organizationId, entityType: "catalogItem", entityId: itemId, action: "update", actorType: "human", description: "Alterou 'Secreto'", severity: "low", createdAt,
        });
      }
    });
  async function pages(s: Seed, who: Who, limit: number) {
    const out: { names: (string | undefined)[]; hasMore: boolean }[] = [];
    for (let cursor: string | undefined, guard = 0; guard < 10; guard++) {
      const page = await inApp(s, who, { limit, cursor });
      out.push({ names: page.logs.map((l) => l.description), hasMore: page.hasMore });
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return out;
  }

  test("com 60 registros escondidos no meio, as páginas são as de uma organização sem eles", async () => {
    const s = await seed();
    const clean = await seed("limpa");
    const id = await add(s, s.owner, "Secreto", "admins");
    for (let i = 1; i <= 7; i++) for (const org of [s, clean]) await lead(org, i, 1000 * i);
    await noise(s, id, 4500, 60);
    for (const limit of [1, 2, 3, 50]) expect(await pages(s, s.other, limit), `limite ${limit}`).toEqual(await pages(clean, clean.other, limit));
    expect((await pages(s, s.other, 50))[0].names).toHaveLength(7);
    // Controle: a gestão recebe os escondidos.
    expect((await pages(s, s.admin, 200))[0].names).toHaveLength(68);
  });

  /** `count` registros de item, um item por registro se `distinct`. */
  const importLogs = (s: Seed, count: number, createdAt: (i: number) => number, entityId: (i: number) => string = () => "importado") =>
    t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("auditLogs", {
          organizationId: s.organizationId, entityType: "catalogItem", entityId: entityId(i), action: "update", actorType: "human", description: `Item ${i}`, severity: "low", createdAt: createdAt(i),
        });
      }
    });
  const follow = async (read: (cursor?: string) => Promise<Page>) => {
    const out: Page[] = [];
    for (let cursor: string | undefined, guard = 0; guard < 30; guard++) {
      const page = await read(cursor);
      out.push(page);
      expect(page.hasMore).toBe(page.nextCursor !== null);
      if (!page.nextCursor) return out;
      cursor = page.nextCursor;
    }
    throw new Error("a paginação não termina");
  };
  const names = (pages: Page[]) => pages.flatMap((p) => p.logs.map((l) => l.description));
  const LEADS = ["Lead 5", "Lead 4", "Lead 3", "Lead 2", "Lead 1"];

  test("3.000 registros escondidos: a página avisa que há mais e as seguintes chegam aos antigos, sem repetir nem pular", async () => {
    const s = await seed();
    for (let i = 1; i <= 5; i++) await lead(s, i, i);
    await importLogs(s, 3000, () => 5000);
    const first = await inApp(s, s.none);
    expect(first).toMatchObject({ logs: [], hasMore: true });
    for (const limit of [2, 50]) expect(names(await follow((cursor) => inApp(s, s.none, { limit, cursor }))), `limite ${limit}`).toEqual(LEADS);
    // Pela REST o cursor de continuação passa pela mesma conferência de formato.
    const rest = await follow(async (cursor) => {
      const res = await t.fetch(`/api/v1/audit-logs${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, { method: "GET", headers: { "X-API-Key": s.none.key } });
      expect(res.status).toBe(200);
      return await res.json();
    });
    expect(names(rest)).toEqual(LEADS);
  });

  test("escondidos entre legíveis de instantes diferentes, com filtro e data: nada some nem se repete", async () => {
    const s = await seed();
    for (let i = 1; i <= 5; i++) await lead(s, i, i * 1000);
    await importLogs(s, 2600, (i) => 500 + i * 2);
    expect(names(await follow((cursor) => inApp(s, s.none, { limit: 1, cursor })))).toEqual(LEADS);
    const read = (startDate: number) => follow((cursor) =>
      as(s.none).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, action: "update", startDate, limit: 2, cursor }));
    expect(names(await read(2500))).toEqual(["Lead 5", "Lead 4", "Lead 3"]);
  });

  test("mais itens distintos que o teto: a página para antes do que não conferiu, em vez de escondê-lo", async () => {
    const s = await seed();
    await importLogs(s, MAX_ITEMS_CHECKED + 50, (i) => 1000 + i, (i) => `x${i}`);
    const read = await follow((cursor) => as(s.admin).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId, severity: "low", action: "update", limit: 100, cursor }));
    expect(new Set(names(read)).size).toBe(MAX_ITEMS_CHECKED + 50);
    expect(names(read)).toHaveLength(MAX_ITEMS_CHECKED + 50);
  });

  test("leituras: sem registro do catálogo, uma só; com escondidos, cada registro é lido uma vez e até o teto", async () => {
    const s = await seed();
    const run = (types: string[], window: number) => t.run(async (ctx) => {
      const calls: { count: number; after: LogPosition | null }[] = [];
      let at = 0;
      const member = (await ctx.db.get(s.none.memberId))!;
      const out = await takeReadableLogs(ctx as unknown as QueryCtx, { member }, {
        window,
        take: async (count, after) => {
          calls.push({ count, after: after ?? null });
          const rows = types.slice(at, at + count).map((entityType, i) => ({ entityType, entityId: "x", createdAt: 9, _creationTime: 1e6 - at - i }));
          at += rows.length;
          return rows as never;
        },
      });
      return { calls, out, read: at };
    });
    const plain = await run(Array(80).fill("lead"), 51);
    expect(plain.calls).toEqual([{ count: 51, after: null }]);
    expect(plain.out).toMatchObject({ stop: "window" });
    const hidden = await run(Array(3000).fill("catalogItem"), 51);
    expect(hidden.out).toMatchObject({ logs: [], stop: "capped", last: { creationTime: 1e6 - MAX_LOGS_READ + 1 } });
    expect(hidden.read).toBe(MAX_LOGS_READ);
    expect(hidden.calls.slice(1).every(({ after }) => after !== null)).toBe(true);
  });

  test("módulo desligado, sem registro do catálogo: a lista de sempre", async () => {
    const s = await seed("off", false);
    await lead(s, 1);
    for (const who of [s.admin, s.manager, s.blindManager, s.none]) expect((await inApp(s, who)).logs.map((l) => l.description)).toEqual(["Lead 1"]);
  });
});
