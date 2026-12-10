/// <reference types="vite/client" />
/**
 * Números do Painel atual (PR-1 do Painel v2) contra uma org semeada:
 *  - "Leads ativos"/"Valor do funil" (`getPipelineOverview`) não contam etapas de ganho/perda nem
 *    lead arquivado; funil acima do teto vem com `capped` ("500+");
 *  - `getTasksOverview` conta atrasadas/de hoje e lista as minhas na ordem certa;
 *  - `getOverviewHeader` conta só membros ativos;
 *  - `getDashboardStats` (REST/MCP/PWA antigo) continua com o mesmo formato;
 *  - `getMyTasks` aceita `now` opcional e funciona sem ele.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { LEAD_COUNT_CAP } from "./boards";
import { DASHBOARD_LEAD_CAP } from "./lib/dashboardOverview";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T15:00:00Z"));
  t = convexTest(schema, modules);
});

afterEach(() => {
  vi.useRealTimers();
});

const HOUR = 3_600_000;

async function seed(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Painel",
      slug: "org-painel",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "agent", removed = false) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        ...(removed ? { removedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin Teste", "admin");
    const agent = await mk("Atendente Teste", "agent");
    await mk("Ex Membro", "agent", true);

    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Funil",
      color: "#3b82f6",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    const stage = async (name: string, order: number, won = false, lost = false) =>
      await ctx.db.insert("stages", {
        organizationId,
        boardId,
        name,
        color: "#6366f1",
        order,
        isClosedWon: won,
        isClosedLost: lost,
        createdAt: now,
        updatedAt: now,
      });
    const novo = await stage("Novo", 0);
    const proposta = await stage("Proposta", 1);
    const ganho = await stage("Ganho", 2, true);
    const perdido = await stage("Perdido", 3, false, true);

    const lead = async (stageId: Id<"stages">, value: number, extra: { archivedAt?: number; board?: Id<"boards"> } = {}) =>
      await ctx.db.insert("leads", {
        organizationId,
        title: "Lead",
        boardId: extra.board ?? boardId,
        stageId,
        value,
        currency: "BRL",
        priority: "medium",
        temperature: "warm",
        tags: [],
        customFields: {},
        conversationStatus: "new",
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
        ...(extra.archivedAt ? { archivedAt: extra.archivedAt } : {}),
      });
    await lead(novo, 100);
    await lead(novo, 50);
    await lead(proposta, 1000);
    await lead(ganho, 5000);
    await lead(perdido, 300);
    await lead(proposta, 9999, { archivedAt: now }); // arquivado: fora de tudo

    const base = {
      organizationId,
      type: "task" as const,
      priority: "medium" as const,
      createdBy: admin.memberId,
      createdAt: now,
      updatedAt: now,
    };
    const task = async (title: string, extra: Record<string, unknown>) =>
      await ctx.db.insert("tasks", { ...base, status: "pending" as const, title, ...extra });
    await task("Atrasada minha", { dueDate: now - 48 * HOUR, assignedTo: admin.memberId, priority: "low" });
    await task("Hoje mais cedo minha", { dueDate: now - HOUR, assignedTo: admin.memberId, priority: "high" });
    await task("Hoje mais tarde do colega", { dueDate: now + HOUR, assignedTo: agent.memberId });
    await task("Futura minha urgente", { dueDate: now + 72 * HOUR, assignedTo: admin.memberId, priority: "urgent" });
    await task("Sem prazo minha", { assignedTo: admin.memberId });
    await task("Concluída atrasada", { dueDate: now - 48 * HOUR, assignedTo: admin.memberId, status: "completed" });

    return { organizationId, admin, agent, boardId, novo };
  });
}

const asUser = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

describe("Painel: números contra org semeada", () => {
  test("ativos e valor do funil sem ganho/perda e sem arquivado", async () => {
    const s = await seed(t);
    const boards = await asUser(s.admin.userId).query(api.dashboard.getPipelineOverview, {
      organizationId: s.organizationId,
    });
    expect(boards).toHaveLength(1);
    const [b] = boards;
    expect(b.openLeads).toBe(3);
    expect(b.openValue).toBe(1150);
    expect(b.capped).toBe(false);
    const byName = Object.fromEntries(b.stages.map((st) => [st.stageName, st.leadCount]));
    expect(byName).toEqual({ Novo: 2, Proposta: 1, Ganho: 1, Perdido: 1 });
  });

  test("funil acima do teto vem marcado (500+)", async () => {
    expect(DASHBOARD_LEAD_CAP).toBe(LEAD_COUNT_CAP);
    const s = await seed(t);
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < LEAD_COUNT_CAP; i++) {
        await ctx.db.insert("leads", {
          organizationId: s.organizationId,
          title: `L${i}`,
          boardId: s.boardId,
          stageId: s.novo,
          value: 1,
          currency: "BRL",
          priority: "medium",
          temperature: "warm",
          tags: [],
          customFields: {},
          conversationStatus: "new",
          lastActivityAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
    });
    const [b] = await asUser(s.admin.userId).query(api.dashboard.getPipelineOverview, {
      organizationId: s.organizationId,
    });
    expect(b.capped).toBe(true);
    // Contou no máximo o teto, nunca o funil inteiro.
    expect(b.stages.reduce((n, st) => n + st.leadCount, 0)).toBe(LEAD_COUNT_CAP);
  });

  test("tarefas: atrasadas, de hoje e as minhas na ordem do painel", async () => {
    const s = await seed(t);
    const now = Date.now();
    const dayStart = now - 10 * HOUR;
    const dayEnd = now + 5 * HOUR;
    const r = await asUser(s.admin.userId).query(api.dashboard.getTasksOverview, {
      organizationId: s.organizationId,
      now,
      dayStart,
      dayEnd,
    });
    // Atrasadas: a de 48 h e a de 1 h atrás (concluída não conta). De hoje: -1 h e +1 h (do colega).
    expect(r.overdue).toBe(2);
    expect(r.dueToday).toBe(2);
    expect(r.countsCapped).toBe(false);
    expect(r.myCount).toBe(4);
    expect(r.myTasks.map((x) => x.title)).toEqual([
      "Hoje mais cedo minha", // atrasada, prioridade alta
      "Atrasada minha", // atrasada, prioridade baixa
      "Futura minha urgente",
      "Sem prazo minha",
    ]);
  });

  test("cabeçalho conta só membros ativos", async () => {
    const s = await seed(t);
    const h = await asUser(s.agent.userId).query(api.dashboard.getOverviewHeader, {
      organizationId: s.organizationId,
    });
    expect(h).toEqual({ organizationName: "Org Painel", teamMemberCount: 2 });
  });

  test("getDashboardStats mantém o formato (REST, MCP e PWA antigo)", async () => {
    const s = await seed(t);
    const stats = await asUser(s.admin.userId).query(api.dashboard.getDashboardStats, {
      organizationId: s.organizationId,
    });
    expect(Object.keys(stats).sort()).toEqual(
      ["leadsBySource", "organizationName", "pendingHandoffs", "pipelineStats", "tasks", "teamMemberCount", "teamPerformance"].sort()
    );
    expect(stats.leadsBySource).toEqual([{ sourceName: "No Source", count: 5 }]);
  });

  test("getMyTasks funciona com e sem `now`", async () => {
    const s = await seed(t);
    const withNow = await asUser(s.admin.userId).query(api.tasks.getMyTasks, {
      organizationId: s.organizationId,
      now: Date.now(),
    });
    const without = await asUser(s.admin.userId).query(api.tasks.getMyTasks, { organizationId: s.organizationId });
    // Com relógio: as duas atrasadas primeiro, por prioridade (alta antes de baixa).
    expect(withNow.map((x: { title: string }) => x.title).slice(0, 2)).toEqual(["Hoje mais cedo minha", "Atrasada minha"]);
    expect(new Set(without.map((x: { title: string }) => x.title))).toEqual(
      new Set(withNow.map((x: { title: string }) => x.title))
    );
    // Sem relógio: prazo crescente, sem prazo por último.
    expect(without.map((x: { title: string }) => x.title)).toEqual([
      "Atrasada minha",
      "Hoje mais cedo minha",
      "Futura minha urgente",
      "Sem prazo minha",
    ]);
  });

  test("outra org não lê o painel", async () => {
    const s = await seed(t);
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Outra",
        slug: "outra",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name: "Fora",
        role: "admin",
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return userId;
    });
    await expect(
      asUser(other).query(api.dashboard.getPipelineOverview, { organizationId: s.organizationId })
    ).rejects.toThrow();
    await expect(
      asUser(other).query(api.dashboard.getTasksOverview, {
        organizationId: s.organizationId,
        now: 0,
        dayStart: 0,
        dayEnd: 1,
      })
    ).rejects.toThrow();
  });
});
