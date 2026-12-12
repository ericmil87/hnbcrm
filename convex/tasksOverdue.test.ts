/// <reference types="vite/client" />
/**
 * Frente F (F4): `GET /api/v1/tasks/overdue` pagina pelas atrasadas ABERTAS mesmo com muitas
 * concluídas vencidas mais recentes (antes elas enchiam a janela fixa e as abertas sumiam com
 * `hasMore: false`). Cursor por prazo; "agora" vem do handler HTTP. Carteira (restrito) idem.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import schema from "./schema";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_tasks_overdue_1";
const NOW = Date.UTC(2026, 10, 20, 12, 0);
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed(t: TestConvex<typeof schema>, opts: { memberScope?: boolean } = {}) {
  const keyHash = await sha256Hex(KEY);
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-overdue",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.memberScope ? { modules: { memberScope: true } } : {}) },
      createdAt: now, updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent") =>
      await ctx.db.insert("teamMembers", {
        organizationId, userId: await ctx.db.insert("users", {}), name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
    const adminId = await mk("Admin", "admin");
    const agentId = await mk("Vendedor", "agent");
    // Número com dono = sinal de carteira (o agente vira restrito com o módulo ligado).
    await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Do vendedor", status: "active",
      ownerMemberIds: [agentId], createdAt: now, updatedAt: now,
    } as any);
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: adminId, name: "k", keyHash, isActive: true, createdAt: now });

    const task = async (title: string, status: "pending" | "in_progress" | "completed", dueDate: number | undefined, assignedTo: Id<"teamMembers">) =>
      await ctx.db.insert("tasks", {
        organizationId, title, type: "task", status, priority: "medium", createdBy: adminId, assignedTo,
        ...(dueDate !== undefined ? { dueDate } : {}),
        ...(status === "completed" ? { completedAt: now } : {}),
        createdAt: now, updatedAt: now,
      } as any);

    // 40 concluídas vencidas MAIS RECENTES que todas as abertas.
    for (let i = 0; i < 40; i++) await task(`feita-${i}`, "completed", NOW - HOUR - i * 1000, adminId);
    // Abertas atrasadas (mais antigas), duas com o MESMO prazo (desempate pelo cursor).
    await task("aberta-1", "pending", NOW - 2 * HOUR, agentId);
    await task("aberta-2", "in_progress", NOW - 3 * HOUR, agentId);
    await task("aberta-3a", "pending", NOW - 4 * HOUR, agentId);
    await task("aberta-3b", "pending", NOW - 4 * HOUR, agentId);
    await task("aberta-admin", "pending", NOW - 5 * HOUR, adminId);
    // Fora: no futuro, sem prazo.
    await task("futura", "pending", NOW + HOUR, agentId);
    await task("sem-prazo", "pending", undefined, agentId);
    return { organizationId, adminId, agentId };
  });
}

async function get(t: TestConvex<typeof schema>, query: string) {
  const res = await t.fetch(`/api/v1/tasks/overdue${query}`, { method: "GET", headers: { "X-API-Key": KEY } });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

describe("GET /api/v1/tasks/overdue", () => {
  test("pagina só as abertas atrasadas, por prazo, mesmo com muitas concluídas vencidas na frente", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    const titles: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const { status, json } = await get(t, `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      expect(status).toBe(200);
      titles.push(...json.tasks.map((x: any) => x.title));
      cursor = json.hasMore ? json.nextCursor : null;
      pages++;
    } while (cursor && pages < 10);
    expect(titles.slice(0, 2)).toEqual(["aberta-1", "aberta-2"]);
    expect([...titles.slice(2, 4)].sort()).toEqual(["aberta-3a", "aberta-3b"]);
    expect(titles[4]).toBe("aberta-admin");
    expect(titles).toHaveLength(5);
    expect(pages).toBe(3);
  });

  test("cursor fora do formato (inclusive o antigo) responde 400; limite inválido = 400 (E2E N12); ausente = padrão", async () => {
    const t = convexTest(schema, modules);
    await seed(t);
    expect((await get(t, "?cursor=123|abc")).status).toBe(400);
    expect((await get(t, "?limit=abc")).status).toBe(400);
    const res = await get(t, "");
    expect(res.status).toBe(200);
    expect(res.json.tasks).toHaveLength(5);
  });

  test("empate de prazo com o cursor no meio do empate: admin e restrito", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberScope: true });
    const DUE = NOW - 10 * HOUR;
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        await ctx.db.insert("tasks", {
          organizationId: s.organizationId, title: `empate-${i}`, type: "task", status: i % 2 ? "in_progress" : "pending",
          priority: "low", createdBy: s.adminId, assignedTo: s.agentId, dueDate: DUE, createdAt: NOW, updatedAt: NOW,
        } as any);
      }
    });
    for (const actorMemberId of [s.adminId, s.agentId]) {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 20; i++) {
        const page: any = await t.query(internal.tasks.internalGetOverdueTasks, {
          organizationId: s.organizationId, now: NOW, limit: 2, actorMemberId, ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.tasks.map((x: any) => x.title));
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
      const ties = seen.filter((x) => x.startsWith("empate-"));
      expect(new Set(ties).size).toBe(5);
      expect(ties).toHaveLength(5); // sem repetir nem pular no meio do empate
      expect(seen).toHaveLength(actorMemberId === s.adminId ? 10 : 9);
    }
  });

  test("restrito: muitas tarefas próprias mais NOVAS (não atrasadas) não escondem as atrasadas antigas", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberScope: true });
    await t.run(async (ctx) => {
      // Mais que o teto do índice por responsável (500) e da varredura da org (1000): o caminho antigo
      // lia só as mais recentes por criação e as atrasadas antigas sumiam com hasMore: false.
      for (let i = 0; i < 1010; i++) {
        await ctx.db.insert("tasks", {
          organizationId: s.organizationId, title: `nova-${i}`, type: "task", status: "pending", priority: "low",
          createdBy: s.adminId, assignedTo: s.agentId, dueDate: NOW + 24 * HOUR, createdAt: NOW, updatedAt: NOW,
        } as any);
      }
    });
    const page: any = await t.query(internal.tasks.internalGetOverdueTasks, {
      organizationId: s.organizationId, now: NOW, limit: 10, actorMemberId: s.agentId,
    });
    expect(page.tasks.map((x: any) => x.title).sort()).toEqual(["aberta-1", "aberta-2", "aberta-3a", "aberta-3b"]);
    expect(page.hasMore).toBe(false);
  });

  test("carteira (restrito): só as próprias, mesma ordem e cursor", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberScope: true });
    const first: any = await t.query(internal.tasks.internalGetOverdueTasks, {
      organizationId: s.organizationId, now: NOW, limit: 3, actorMemberId: s.agentId,
    });
    expect(first.tasks.map((x: any) => x.title).slice(0, 2)).toEqual(["aberta-1", "aberta-2"]);
    expect(first.hasMore).toBe(true);
    const second: any = await t.query(internal.tasks.internalGetOverdueTasks, {
      organizationId: s.organizationId, now: NOW, limit: 3, cursor: first.nextCursor, actorMemberId: s.agentId,
    });
    const all = [...first.tasks, ...second.tasks].map((x: any) => x.title);
    expect(all.sort()).toEqual(["aberta-1", "aberta-2", "aberta-3a", "aberta-3b"]);
    expect(second.hasMore).toBe(false);
  });

  test("restrito: janela da org cheia de atrasadas de OUTRO membro devolve página vazia com hasMore e o cursor avança", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { memberScope: true });
    await t.run(async (ctx) => {
      // 510 atrasadas do admin MAIS RECENTES que as do vendedor: enchem a janela da org (500).
      for (let i = 0; i < 510; i++) {
        await ctx.db.insert("tasks", {
          organizationId: s.organizationId, title: `alheia-${i}`, type: "task", status: "pending", priority: "low",
          createdBy: s.adminId, assignedTo: s.adminId, dueDate: NOW - HOUR - 10 - i, createdAt: NOW, updatedAt: NOW,
        } as any);
      }
    });
    const pages: any[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 10; i++) {
      const page: any = await t.query(internal.tasks.internalGetOverdueTasks, {
        organizationId: s.organizationId, now: NOW, limit: 10, actorMemberId: s.agentId, ...(cursor ? { cursor } : {}),
      });
      pages.push(page);
      if (!page.hasMore) break;
      cursor = page.nextCursor;
    }
    expect(pages[0].tasks).toHaveLength(0);
    expect(pages[0].hasMore).toBe(true);
    const titles = pages.flatMap((p) => p.tasks.map((x: any) => x.title));
    expect(titles.sort()).toEqual(["aberta-1", "aberta-2", "aberta-3a", "aberta-3b"]);
    expect(pages[pages.length - 1].hasMore).toBe(false);
  });
});
