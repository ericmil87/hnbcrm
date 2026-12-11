/// <reference types="vite/client" />
/**
 * Defeitos do lado REST achados pelo E2E do `hnbcrm-mcp` 0.7.0 (11/12/2026), um teste por defeito:
 * D2 `assignedTo`/`checklist` em /tasks/update; D3 datas ISO em tarefas; D4 mensagens mais recentes paginadas + 404;
 * D6 `qualification` em /leads/update; D7 chave ausente/inválida = 401; D8 erros sem pilha/caminho interno e com o
 * status certo; D13 `limit` em /tasks/my.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_mcp_defects_0001";
const OTHER_KEY = "hnb_test_mcp_defects_0002";
const NOW = Date.UTC(2026, 11, 11, 15);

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

async function seed(messageCount = 0) {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const mkOrg = async (slug: string, key: string) => {
      const organizationId = await ctx.db.insert("organizations", {
        name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const adminId = await ctx.db.insert("teamMembers", {
        organizationId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: adminId, name: "k", keyHash: await sha256Hex(key), isActive: true, createdAt: now,
      });
      const boardId = await ctx.db.insert("boards", {
        organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
      });
      const stageId = await ctx.db.insert("stages", {
        organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
        createdAt: now, updatedAt: now,
      });
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "Lead", contactId, boardId, stageId, value: 100, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "webchat", status: "active", lastMessageAt: now,
        messageCount: 0, createdAt: now, updatedAt: now,
      } as any);
      return { organizationId, adminId, leadId, conversationId };
    };
    const a = await mkOrg("org-a", KEY);
    const b = await mkOrg("org-b", OTHER_KEY);
    const otherMember = await ctx.db.insert("teamMembers", {
      organizationId: a.organizationId, name: "Vendedora", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    for (let i = 0; i < messageCount; i++) {
      await ctx.db.insert("messages", {
        organizationId: a.organizationId, conversationId: a.conversationId, leadId: a.leadId, direction: "inbound",
        senderType: "contact", content: `msg-${i}`, contentType: "text", isInternal: false, createdAt: now + i,
      } as any);
    }
    return { a, b, otherMember };
  });
  const get = (path: string, key = KEY) => t.fetch(path, { method: "GET", headers: { "X-API-Key": key } });
  const post = (path: string, body: unknown, key = KEY) =>
    t.fetch(path, { method: "POST", headers: { "X-API-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { t, ids, get, post };
}

const noInternals = (text: string) => {
  expect(text).not.toMatch(/\bat\s+\S*\s*\(?\.\.?\/convex\//);
  expect(text).not.toMatch(/\.ts:\d+:\d+/);
  expect(text).not.toMatch(/Uncaught|ArgumentValidationError/);
};

describe("D7: chave ausente ou inválida = 401", () => {
  test("sem chave e com chave inválida respondem 401 (antes 500), inclusive nas rotas de área", async () => {
    const { t } = await seed();
    for (const path of ["/api/v1/leads", "/api/v1/tasks", "/api/v1/campaigns", "/api/v1/groups"]) {
      const none = await t.fetch(path, { method: "GET" });
      expect(none.status, path).toBe(401);
      expect((await none.json()).error).toBe("API key required");
      const bad = await t.fetch(path, { method: "GET", headers: { "X-API-Key": "nope" } });
      expect(bad.status, path).toBe(401);
      expect((await bad.json()).code).toBe(401);
    }
  });
});

describe("D8: erros sem pilha nem caminho interno, com o status certo", () => {
  test("apagar lead já apagado = 404 limpo (antes 500 com pilha)", async () => {
    const { ids, post } = await seed();
    expect((await post("/api/v1/leads/delete", { leadId: ids.a.leadId })).status).toBe(200);
    const again = await post("/api/v1/leads/delete", { leadId: ids.a.leadId });
    expect(again.status).toBe(404);
    const body = await again.json();
    expect(body.error).toBe("Lead not found");
    noInternals(JSON.stringify(body));
  });

  test("id malformado = 400 com o campo e o tipo esperado, sem o valor recusado", async () => {
    const { get } = await seed();
    const res = await get("/api/v1/leads/get?id=nao_existe_123");
    expect(res.status).toBe(400);
    const body = await res.json();
    // O texto exato do validador muda entre o backend real e o convex-test (o formato real é coberto em restErrors.test.ts).
    expect(body.error).toMatch(/^Invalid value.*leads/);
    expect(body.error).not.toContain("nao_existe_123");
    noInternals(JSON.stringify(body));
  });

  test("lead de outra org = 404, não 500", async () => {
    const { ids, post } = await seed();
    const res = await post("/api/v1/leads/update", { leadId: ids.b.leadId, title: "x" });
    expect(res.status).toBe(404);
    noInternals(JSON.stringify(await res.json()));
  });
});

describe("D6: qualification em /leads/update", () => {
  test("grava o BANT, recalcula o score e registra na linha do tempo", async () => {
    const { t, ids, post } = await seed();
    const res = await post("/api/v1/leads/update", {
      leadId: ids.a.leadId, value: 456, qualification: { budget: true, need: true, score: 99 },
    });
    expect(res.status).toBe(200);
    const { lead, acts } = await t.run(async (ctx) => ({
      lead: await ctx.db.get(ids.a.leadId),
      acts: await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", ids.a.leadId)).collect(),
    }));
    expect(lead?.value).toBe(456);
    expect(lead?.qualification).toEqual({ budget: true, need: true, score: 2 });
    expect(acts.some((a) => a.type === "qualification_update")).toBe(true);
  });
});

describe("D2/D3: tarefas", () => {
  async function createTask(post: (p: string, b: unknown) => Promise<Response>, body: Record<string, unknown>) {
    const res = await post("/api/v1/tasks/create", { title: "Ligar", ...body });
    expect(res.status).toBe(201);
    return (await res.json()).taskId as Id<"tasks">;
  }

  test("criar com dueDate ISO grava em ms; data inválida = 400 (antes 500)", async () => {
    const { t, post } = await seed();
    const taskId = await createTask(post, { dueDate: "2026-12-14T23:26:39Z", recurrence: { pattern: "weekly", endDate: "2027-01-31" } });
    const task = await t.run(async (ctx) => await ctx.db.get(taskId));
    expect(task?.dueDate).toBe(Date.parse("2026-12-14T23:26:39Z"));
    expect(task?.recurrence?.endDate).toBe(Date.parse("2027-01-31"));
    const bad = await post("/api/v1/tasks/create", { title: "x", dueDate: "amanhã" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/dueDate must be a timestamp in milliseconds or an ISO 8601 date/);
  });

  test("filtro dueBefore ISO filtra de verdade; valor inválido = 400 (antes ignorado em silêncio)", async () => {
    const { post, get } = await seed();
    await createTask(post, { dueDate: Date.UTC(2026, 11, 20) });
    const early = await createTask(post, { dueDate: Date.UTC(2026, 11, 12) });
    const res = await get("/api/v1/tasks?dueBefore=2026-12-15T00:00:00Z");
    expect(res.status).toBe(200);
    const { tasks } = await res.json();
    expect(tasks.map((x: { _id: string }) => x._id)).toEqual([early]);
    const bad = await get("/api/v1/tasks?dueBefore=semana-que-vem");
    expect(bad.status).toBe(400);
  });

  test("update aplica assignedTo e checklist (antes success:true sem mudar nada) e a data ISO", async () => {
    const { t, ids, post } = await seed();
    const taskId = await createTask(post, { checklist: [{ id: "a", title: "item a", completed: false }] });
    const res = await post("/api/v1/tasks/update", {
      taskId, title: "editada", dueDate: "2026-12-18T12:00:00Z", assignedTo: ids.otherMember,
      checklist: [{ id: "x1", title: "novo item", completed: true }],
    });
    expect(res.status).toBe(200);
    const task = await t.run(async (ctx) => await ctx.db.get(taskId));
    expect(task?.title).toBe("editada");
    expect(task?.assignedTo).toBe(ids.otherMember);
    expect(task?.assigneeIds).toEqual([ids.otherMember]);
    expect(task?.checklist).toEqual([{ id: "x1", title: "novo item", completed: true }]);
    expect(task?.dueDate).toBe(Date.parse("2026-12-18T12:00:00Z"));
  });

  test("update com responsável de outra org falha sem gravar nada", async () => {
    const { t, ids, post } = await seed();
    const taskId = await createTask(post, {});
    const res = await post("/api/v1/tasks/update", { taskId, title: "não pode", assignedTo: ids.b.adminId });
    expect(res.status).toBeGreaterThanOrEqual(400);
    noInternals(JSON.stringify(await res.json()));
    const task = await t.run(async (ctx) => await ctx.db.get(taskId));
    expect(task?.title).toBe("Ligar");
    expect(task?.assignedTo).toBeUndefined();
  });

  test("update com assignedTo null tira o responsável", async () => {
    const { t, ids, post } = await seed();
    const taskId = await createTask(post, { assignedTo: ids.otherMember });
    expect((await post("/api/v1/tasks/update", { taskId, assignedTo: null })).status).toBe(200);
    const task = await t.run(async (ctx) => await ctx.db.get(taskId));
    expect(task?.assignedTo).toBeUndefined();
    expect(task?.assigneeIds).toEqual([]);
  });

  test("D13: /tasks/my respeita limit", async () => {
    const { ids, post, get } = await seed();
    for (let i = 0; i < 3; i++) await createTask(post, { assignedTo: ids.a.adminId });
    expect((await (await get("/api/v1/tasks/my")).json()).tasks).toHaveLength(3);
    expect((await (await get("/api/v1/tasks/my?limit=2")).json()).tasks).toHaveLength(2);
  });
});

describe("D4: /conversations/messages", () => {
  test("devolve as MAIS RECENTES em ordem cronológica, com cursor para as anteriores", async () => {
    const { ids, get } = await seed(7);
    const base = `/api/v1/conversations/messages?conversationId=${ids.a.conversationId}&limit=3`;
    const p1 = await (await get(base)).json();
    expect(p1.messages.map((m: { content: string }) => m.content)).toEqual(["msg-4", "msg-5", "msg-6"]);
    expect(p1.hasMore).toBe(true);
    const p2 = await (await get(`${base}&cursor=${encodeURIComponent(p1.nextCursor)}`)).json();
    expect(p2.messages.map((m: { content: string }) => m.content)).toEqual(["msg-1", "msg-2", "msg-3"]);
    const p3 = await (await get(`${base}&cursor=${encodeURIComponent(p2.nextCursor)}`)).json();
    expect(p3.messages.map((m: { content: string }) => m.content)).toEqual(["msg-0"]);
    expect(p3.hasMore).toBe(false);
    expect(p3.nextCursor).toBeNull();
  });

  test("conversa de outra org ou apagada = 404 (antes 200 com lista vazia)", async () => {
    const { t, ids, get } = await seed(1);
    const other = await get(`/api/v1/conversations/messages?conversationId=${ids.b.conversationId}`);
    expect(other.status).toBe(404);
    await t.run(async (ctx) => {
      for (const m of await ctx.db.query("messages").collect()) await ctx.db.delete(m._id);
      await ctx.db.delete(ids.a.conversationId);
    });
    const gone = await get(`/api/v1/conversations/messages?conversationId=${ids.a.conversationId}`);
    expect(gone.status).toBe(404);
    expect((await gone.json()).error).toBe("Conversation not found");
  });
});
