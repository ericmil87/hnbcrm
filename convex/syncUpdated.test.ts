/// <reference types="vite/client" />
/**
 * Sincronização incremental da REST (frente M, P1-4): `updatedSince` (ms ou ISO) em `/leads`, `/contacts`,
 * `/conversations`, `/tasks`; `/handoffs` com `conversationId`, `leadId` e `since`. Ordem crescente, cursor sem
 * pular/repetir com vários registros no mesmo milissegundo, 400 ao combinar com os filtros da lista.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { pageHandoffsByChange } from "./lib/syncUpdated";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 11, 15);
const KEY = "hnb_test_sync_0001";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function seed() {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: adminId, name: "k", keyHash: await sha256Hex(KEY), isActive: true, createdAt: now });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    return { organizationId, adminId, boardId, stageId };
  });
  return { t, ...ids };
}

async function get(t: ReturnType<typeof convexTest>, path: string) {
  const res = await t.fetch(path, { method: "GET", headers: { "X-API-Key": KEY } });
  return { status: res.status, body: (await res.json()) as any };
}

describe("updatedSince", () => {
  test("/leads: crescente por updatedAt, sem pular nem repetir no mesmo ms; ISO aceito", async () => {
    const { t, organizationId, boardId, stageId } = await seed();
    const titles: Array<[string, number]> = [
      ["antigo", NOW - 10_000],
      ["b1", NOW - 5_000],
      ["b2", NOW - 5_000],
      ["b3", NOW - 5_000],
      ["c", NOW - 4_000],
      ["d", NOW - 3_000],
    ];
    await t.run(async (ctx) => {
      // Inseridos fora de ordem: a ordem da resposta é a do updatedAt.
      for (const [title, updatedAt] of [...titles].reverse()) {
        await ctx.db.insert("leads", {
          organizationId, title, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "cold",
          tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: updatedAt, createdAt: updatedAt, updatedAt,
        });
      }
    });
    const seen: string[] = [];
    let path = `/api/v1/leads?limit=2&updatedSince=${new Date(NOW - 5_000).toISOString()}`;
    for (let i = 0; i < 6; i++) {
      const r = await get(t, path);
      expect(r.status).toBe(200);
      seen.push(...r.body.leads.map((l: any) => l.title));
      if (!r.body.hasMore) break;
      path = `/api/v1/leads?limit=2&updatedSince=${NOW - 5_000}&cursor=${r.body.nextCursor}`;
    }
    expect(seen.slice(0, 3).sort()).toEqual(["b1", "b2", "b3"]);
    expect(seen.slice(3)).toEqual(["c", "d"]);
  });

  test("combinar com filtro da lista = 400; valor inválido = 400; cursor de outra listagem = erro", async () => {
    const { t, boardId } = await seed();
    expect((await get(t, `/api/v1/leads?updatedSince=${NOW}&boardId=${boardId}`)).status).toBe(400);
    expect((await get(t, `/api/v1/tasks?updatedSince=${NOW}&status=pending`)).status).toBe(400);
    expect((await get(t, `/api/v1/leads?updatedSince=ontem`)).status).toBe(400);
    expect((await get(t, `/api/v1/leads?updatedSince=${NOW}&cursor=abc`)).status).toBeGreaterThanOrEqual(400);
  });

  test("/contacts, /conversations e /tasks devolvem só o que mudou desde o instante", async () => {
    const { t, organizationId, adminId } = await seed();
    await t.run(async (ctx) => {
      for (const [firstName, updatedAt] of [["velho", NOW - 60_000], ["novo", NOW - 1_000]] as const) {
        await ctx.db.insert("contacts", { organizationId, firstName, tags: [], createdAt: updatedAt, updatedAt });
        await ctx.db.insert("conversations", {
          organizationId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: updatedAt, updatedAt,
        } as any);
        await ctx.db.insert("tasks", {
          organizationId, title: firstName, type: "task", status: "pending", priority: "medium", createdBy: adminId, createdAt: updatedAt, updatedAt,
        } as any);
      }
    });
    const since = NOW - 30_000;
    const contacts = await get(t, `/api/v1/contacts?updatedSince=${since}`);
    expect(contacts.body.contacts.map((c: any) => c.firstName)).toEqual(["novo"]);
    const conversations = await get(t, `/api/v1/conversations?updatedSince=${since}`);
    expect(conversations.status).toBe(200);
    expect(conversations.body.conversations).toHaveLength(1);
    const tasks = await get(t, `/api/v1/tasks?updatedSince=${since}`);
    expect(tasks.body.tasks.map((x: any) => x.title)).toEqual(["novo"]);
  });
});

describe("syncedUntil e data sozinha", () => {
  test("modo sincronização devolve syncedUntil = relógio da rota − 10 s; lista comum não", async () => {
    const { t } = await seed();
    for (const path of ["/api/v1/leads", "/api/v1/contacts", "/api/v1/conversations", "/api/v1/tasks"]) {
      const sync = await get(t, `${path}?updatedSince=${NOW - 60_000}`);
      expect(sync.status).toBe(200);
      expect(sync.body.syncedUntil).toBe(NOW - 10_000);
      expect((await get(t, path)).body.syncedUntil).toBeUndefined();
    }
    expect((await get(t, `/api/v1/handoffs?since=${NOW - 60_000}`)).body.syncedUntil).toBe(NOW - 10_000);
  });

  test("updatedSince só com a data = 00:00 do dia no fuso da org (não 23:59)", async () => {
    const { t, organizationId } = await seed();
    // 11/12/2026 00:30 em São Paulo (UTC−3) = 03:30Z; 10/12 23:30 local = 02:30Z do dia 11.
    const inDay = Date.UTC(2026, 11, 11, 3, 30);
    const dayBefore = Date.UTC(2026, 11, 11, 2, 30);
    await t.run(async (ctx) => {
      await ctx.db.insert("contacts", { organizationId, firstName: "dentro", tags: [], createdAt: inDay, updatedAt: inDay });
      await ctx.db.insert("contacts", { organizationId, firstName: "antes", tags: [], createdAt: dayBefore, updatedAt: dayBefore });
    });
    const r = await get(t, "/api/v1/contacts?updatedSince=2026-12-11");
    expect(r.status).toBe(200);
    expect(r.body.contacts.map((c: any) => c.firstName)).toEqual(["dentro"]);
  });
});

describe("/handoffs", () => {
  test("conversationId/leadId malformado = 400 (não 500)", async () => {
    const { t } = await seed();
    const bad = await get(t, "/api/v1/handoffs?conversationId=nao-e-um-id");
    expect(bad.status).toBe(400);
    expect((await get(t, "/api/v1/handoffs?leadId=xyz")).status).toBe(400);
  });

  test("since pega criados E resolvidos desde o instante; leadId filtra", async () => {
    const { t, organizationId, adminId, boardId, stageId } = await seed();
    const ids = await t.run(async (ctx) => {
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "L", boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "cold",
        tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      });
      const mk = (createdAt: number, extra: Record<string, unknown> = {}) =>
        ctx.db.insert("handoffs", {
          organizationId, leadId, fromMemberId: adminId, reason: "r", suggestedActions: [], status: "pending", createdAt, ...extra,
        } as any);
      const oldResolved = await mk(NOW - 60_000, { status: "accepted", resolvedAt: NOW - 2_000 });
      const oldOpen = await mk(NOW - 60_000);
      const fresh = await mk(NOW - 1_000);
      return { leadId, oldResolved, oldOpen, fresh };
    });
    const r = await get(t, `/api/v1/handoffs?since=${NOW - 10_000}`);
    expect(r.status).toBe(200);
    expect(r.body.handoffs.map((h: any) => h._id)).toEqual([ids.oldResolved, ids.fresh]);
    const byLead = await get(t, `/api/v1/handoffs?leadId=${ids.leadId}`);
    expect(byLead.body.handoffs).toHaveLength(3);
  });

  test("pageHandoffsByChange: janela truncada não devolve o que pode ter vizinho não lido", () => {
    const h = (id: string, createdAt: number, resolvedAt?: number) => ({ _id: id as any, createdAt, resolvedAt });
    const page = pageHandoffsByChange([h("a", 10), h("b", 20), h("c", 30)], { from: 0, cursor: null, limit: 10, truncatedAt: 30 });
    expect(page.items.map((x) => x._id)).toEqual(["a", "b"]);
    expect(page.hasMore).toBe(true);
    const next = pageHandoffsByChange([h("a", 10), h("b", 20), h("c", 30), h("d", 30)], {
      from: 20,
      cursor: { u: 20, t: 0, i: ["b"] },
      limit: 10,
      truncatedAt: null,
    });
    expect(next.items.map((x) => x._id)).toEqual(["c", "d"]);
  });
});
