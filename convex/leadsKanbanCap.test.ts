/// <reference types="vite/client" />
/**
 * `leads.getLeads` para quem vê tudo (admin): o teto da lista corta os MAIS ANTIGOS e leads
 * arquivados não ocupam vaga. Regressão: o Kanban lia `take(200)` ascendente e só depois tirava os
 * arquivados, então um funil com mais de 200 leads mostrava os 200 mais velhos e os novos sumiam.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

type LeadSpec = { title: string; archived?: boolean; board?: "b1" | "b2"; stage?: "s1" | "s2" };

async function seed(specs: LeadSpec[]) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Empresa Teste",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "admin@example.test" });
    await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active",
      createdAt: now, updatedAt: now,
    });
    const board = async (name: string, order: number) => {
      const boardId = await ctx.db.insert("boards", {
        organizationId, name, color: "#3b82f6", isDefault: order === 0, order, createdAt: now, updatedAt: now,
      });
      const stage = async (sname: string, sorder: number) =>
        await ctx.db.insert("stages", {
          organizationId, boardId, name: sname, color: "#6366f1", order: sorder,
          isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
        });
      return { boardId, s1: await stage(`${name} Novo`, 0), s2: await stage(`${name} Visita`, 1) };
    };
    const boards = { b1: await board("Funil 1", 0), b2: await board("Funil 2", 1) };
    const ids: Record<string, Id<"leads">> = {};
    for (const spec of specs) {
      // Um milissegundo por lead: a ordem de criação fica estrita e o teste não depende de empate.
      vi.advanceTimersByTime(1);
      const at = Date.now();
      const b = boards[spec.board ?? "b1"];
      ids[spec.title] = await ctx.db.insert("leads", {
        organizationId, title: spec.title, boardId: b.boardId, stageId: b[spec.stage ?? "s1"], value: 1,
        currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {},
        conversationStatus: "active", lastActivityAt: at, createdAt: at, updatedAt: at,
        ...(spec.archived ? { archivedAt: at } : {}),
      } as any);
    }
    return { organizationId, userId, boards, ids };
  });
}

const titles = (rows: Array<{ title: string }>) => rows.map((r) => r.title);
const range = (prefix: string, n: number, extra: Partial<LeadSpec> = {}): LeadSpec[] =>
  Array.from({ length: n }, (_, i) => ({ title: `${prefix} ${i}`, ...extra }));

describe("getLeads (admin): teto corta os mais antigos e arquivado não ocupa vaga", () => {
  test("arquivados antigos não escondem os leads ativos do funil", async () => {
    // 150 arquivados criados primeiro e 100 ativos depois. Com o bug, o Kanban via 50 ativos.
    const s = await seed([...range("arquivado", 150, { archived: true }), ...range("ativo", 100)]);
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, { organizationId: s.organizationId, boardId: s.boards.b1.boardId });
    expect(rows).toHaveLength(100);
    expect(titles(rows).every((x) => x.startsWith("ativo"))).toBe(true);
  });

  test("funil com mais leads que o teto mostra os mais recentes, em ordem de criação", async () => {
    const s = await seed(range("lead", 230));
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, { organizationId: s.organizationId, boardId: s.boards.b1.boardId });
    expect(rows).toHaveLength(200);
    expect(titles(rows)).toContain("lead 229");
    expect(titles(rows)).not.toContain("lead 29");
    expect(titles(rows)[0]).toBe("lead 30");
    expect(titles(rows)[199]).toBe("lead 229");
  });

  test("limite explícito também corta os mais antigos", async () => {
    const s = await seed(range("lead", 10));
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, {
      organizationId: s.organizationId, boardId: s.boards.b1.boardId, limit: 3,
    });
    expect(titles(rows)).toEqual(["lead 7", "lead 8", "lead 9"]);
  });

  test("archivedOnly lista só arquivados do funil, mesmo com muitos ativos mais antigos", async () => {
    const s = await seed([...range("ativo", 210), ...range("arquivado", 5, { archived: true })]);
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, {
      organizationId: s.organizationId, boardId: s.boards.b1.boardId, archivedOnly: true,
    });
    expect(titles(rows).sort()).toEqual(range("arquivado", 5).map((x) => x.title).sort());
  });

  test("só leads do funil pedido", async () => {
    const s = await seed([...range("b1", 3), ...range("b2", 4, { board: "b2" })]);
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, { organizationId: s.organizationId, boardId: s.boards.b2.boardId });
    expect(titles(rows)).toEqual(["b2 0", "b2 1", "b2 2", "b2 3"]);
  });

  test("sem funil (seletores de lead): mais recentes e sem arquivados", async () => {
    const s = await seed([...range("velho", 250), ...range("arquivado", 20, { archived: true }), { title: "novo", board: "b2" }]);
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, { organizationId: s.organizationId });
    expect(rows).toHaveLength(200);
    expect(titles(rows)).toContain("novo");
    expect(titles(rows).some((x) => x.startsWith("arquivado"))).toBe(false);
  });

  test("por etapa: arquivados não ocupam o limite", async () => {
    const s = await seed([
      ...range("ativo", 3, { stage: "s2" }),
      ...range("arquivado", 10, { stage: "s2", archived: true }),
    ]);
    const admin = t.withIdentity({ subject: `${s.userId}|s1` });
    const rows = await admin.query(api.leads.getLeads, {
      organizationId: s.organizationId, stageId: s.boards.b1.s2, limit: 3,
    });
    expect(titles(rows)).toEqual(["ativo 0", "ativo 1", "ativo 2"]);
  });
});
