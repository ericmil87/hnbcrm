/// <reference types="vite/client" />
/**
 * Defeitos do lado REST achados pelo E2E do `hnbcrm-mcp` 0.7.0 (11/12/2026), um teste por defeito:
 * D2 `assignedTo`/`checklist` em /tasks/update; D3 datas ISO em tarefas; D4 mensagens mais recentes paginadas + 404;
 * D6 `qualification` em /leads/update; D7 chave ausente/inválida = 401; D8 erros sem pilha/caminho interno e com o
 * status certo; D13 `limit` em /tasks/my.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { isPaginationCursorError } from "./lib/cursor";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_mcp_defects_0001";
const OTHER_KEY = "hnb_test_mcp_defects_0002";
const AGENT_KEY = "hnb_test_mcp_defects_0003";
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
    await ctx.db.insert("apiKeys", {
      organizationId: a.organizationId, teamMemberId: otherMember, name: "agente", keyHash: await sha256Hex(AGENT_KEY), isActive: true, createdAt: now,
    });
    const thirdMember = await ctx.db.insert("teamMembers", {
      organizationId: a.organizationId, name: "Terceira", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("webhooks", {
      organizationId: a.organizationId, name: "todos", url: "https://example.test/hook", events: ["*"], secret: "s", isActive: true, createdAt: now,
    });
    for (let i = 0; i < messageCount; i++) {
      await ctx.db.insert("messages", {
        organizationId: a.organizationId, conversationId: a.conversationId, leadId: a.leadId, direction: "inbound",
        senderType: "contact", content: `msg-${i}`, contentType: "text", isInternal: false, createdAt: now + i,
      } as any);
    }
    return { a, b, otherMember, thirdMember };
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

  test("qualification idêntica à gravada não gera atividade nem webhook", async () => {
    const { t, ids, post } = await seed();
    expect((await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: { budget: true, need: true } })).status).toBe(200);
    const countActs = async () =>
      (await t.run(async (ctx) => ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", ids.a.leadId)).collect()))
        .filter((a) => a.type === "qualification_update").length;
    expect(await countActs()).toBe(1);
    expect((await scheduledEvents(t)).filter((e) => e === "lead.qualification_updated")).toHaveLength(1);

    // Mesmo BANT (o score enviado é ignorado e recalculado): nada novo.
    expect((await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: { budget: true, need: true, score: 7 } })).status).toBe(200);
    expect(await countActs()).toBe(1);
    const events = await scheduledEvents(t);
    expect(events.filter((e) => e === "lead.qualification_updated")).toHaveLength(1);
    expect(events.filter((e) => e === "lead.updated")).toHaveLength(0);

    // Mudou um campo: volta a registrar.
    expect((await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: { budget: true, need: true, timeline: true } })).status).toBe(200);
    expect(await countActs()).toBe(2);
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
    // Só data = 23:59 do dia no fuso da org (America/Sao_Paulo), como o app.
    expect(task?.recurrence?.endDate).toBe(Date.parse("2027-01-31T23:59:00-03:00"));
    const bad = await post("/api/v1/tasks/create", { title: "x", dueDate: "amanhã" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/dueDate must be unix time in milliseconds or an ISO 8601 date/);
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

async function scheduledEvents(t: Awaited<ReturnType<typeof seed>>["t"]): Promise<string[]> {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect())
      .map((f) => (f.args[0] as { event?: string })?.event)
      .filter((e): e is string => typeof e === "string")
  );
}

describe("revisão: a borda nova mantém 403 e 429", () => {
  test("403 de permissão continua com o corpo único", async () => {
    const { ids, post } = await seed();
    const res = await post("/api/v1/leads/delete", { leadId: ids.a.leadId }, AGENT_KEY);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Permissão insuficiente", code: 403 });
  });

  test("429 com Retry-After continua (limite decidido no texto cru)", async () => {
    const { t, get } = await seed();
    await t.run(async (ctx) => {
      for (const k of await ctx.db.query("apiKeys").collect()) await ctx.db.patch(k._id, { rateWindowStart: Date.now(), rateWindowCount: 300 });
    });
    const res = await get("/api/v1/leads");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).error).toMatch(/Rate limit exceeded/);
  });

  test("chave cujo membro foi apagado = 401", async () => {
    const { t, ids, post } = await seed();
    await t.run(async (ctx) => ctx.db.delete(ids.otherMember));
    const res = await post("/api/v1/tasks/create", { title: "x" }, AGENT_KEY);
    expect(res.status).toBe(401);
  });
});

describe("revisão: datas de tarefa no fuso da org", () => {
  test("só data = 23:59 em São Paulo; sem offset = hora local; com Z = o instante; decimal trunca", async () => {
    const { t, post } = await seed();
    const mk = async (dueDate: unknown) => {
      const res = await post("/api/v1/tasks/create", { title: "d", dueDate });
      expect(res.status).toBe(201);
      const id = (await res.json()).taskId as Id<"tasks">;
      return (await t.run(async (ctx) => ctx.db.get(id)))?.dueDate;
    };
    expect(await mk("2026-12-14")).toBe(Date.parse("2026-12-14T23:59:00-03:00"));
    expect(await mk("2026-12-14T15:00")).toBe(Date.parse("2026-12-14T15:00:00-03:00"));
    expect(await mk("2026-12-14T15:00:00Z")).toBe(Date.parse("2026-12-14T15:00:00Z"));
    expect(await mk(1767225600000.9)).toBe(1767225600000);
  });

  test("segundos, data impossível e hora 24 = 400 com mensagem clara", async () => {
    const { post, get } = await seed();
    const secs = await post("/api/v1/tasks/create", { title: "x", dueDate: 1767225600 });
    expect(secs.status).toBe(400);
    expect((await secs.json()).error).toMatch(/milliseconds/);
    expect((await post("/api/v1/tasks/create", { title: "x", dueDate: "2026-02-30" })).status).toBe(400);
    expect((await post("/api/v1/tasks/create", { title: "x", dueDate: "2026-12-14T24:00" })).status).toBe(400);
    expect((await get("/api/v1/tasks?dueAfter=1767225600")).status).toBe(400);
  });

  test("filtro dueBefore só com data usa o fim do dia no fuso da org", async () => {
    const { post, get } = await seed();
    const lateId = (await (await post("/api/v1/tasks/create", { title: "tarde", dueDate: "2026-12-14T22:00" })).json()).taskId;
    await post("/api/v1/tasks/create", { title: "amanhã", dueDate: "2026-12-15T09:00" });
    const { tasks } = await (await get("/api/v1/tasks?dueBefore=2026-12-14")).json();
    expect(tasks.map((x: { _id: string }) => x._id)).toEqual([lateId]);
  });
});

describe("revisão: assignedTo em /tasks/update", () => {
  async function newTask(post: (p: string, b: unknown) => Promise<Response>, body: Record<string, unknown> = {}) {
    return (await (await post("/api/v1/tasks/create", { title: "T", ...body })).json()).taskId as Id<"tasks">;
  }

  test("responsável de outra org = 400 com a mensagem exata citando assignedTo", async () => {
    const { ids, post } = await seed();
    const taskId = await newTask(post);
    const res = await post("/api/v1/tasks/update", { taskId, assignedTo: ids.b.adminId });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "assignedTo: Responsável não encontrado nesta organização", code: 400 });
  });

  test("id malformado ou de outra tabela = 400 citando assignedTo (nunca assignee.to)", async () => {
    const { ids, post } = await seed();
    const taskId = await newTask(post);
    const bad = await post("/api/v1/tasks/update", { taskId, assignedTo: "não é id!" });
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/^assignedTo must be a team member id/);
    const wrongTable = await post("/api/v1/tasks/update", { taskId, assignedTo: ids.a.leadId });
    expect(wrongTable.status).toBe(400);
    const body = await wrongTable.json();
    expect(body.error).toBe("assignedTo: not a team member id");
    expect(JSON.stringify(body)).not.toMatch(/assignee\.to/);
  });

  test("já responsável entre vários = nada muda (os demais ficam, sem auditoria nem webhook)", async () => {
    const { t, ids, post } = await seed();
    const taskId = await newTask(post);
    await t.run(async (ctx) => ctx.db.patch(taskId, { assignedTo: ids.otherMember, assigneeIds: [ids.otherMember, ids.thirdMember] }));
    const assignAudits = async () =>
      await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((l) => l.action === "assign").length);
    const auditsBefore = await assignAudits();
    const eventsBefore = (await scheduledEvents(t)).filter((e) => e === "task.assigned").length;
    expect((await post("/api/v1/tasks/update", { taskId, assignedTo: ids.thirdMember })).status).toBe(200);
    const task = await t.run(async (ctx) => ctx.db.get(taskId));
    expect(task?.assigneeIds).toEqual([ids.otherMember, ids.thirdMember]);
    expect(await assignAudits()).toBe(auditsBefore);
    expect((await scheduledEvents(t)).filter((e) => e === "task.assigned").length).toBe(eventsBefore);
  });

  test("responsável diferente troca de verdade (como /tasks/assign)", async () => {
    const { t, ids, post } = await seed();
    const taskId = await newTask(post, { assignedTo: ids.otherMember });
    expect((await post("/api/v1/tasks/update", { taskId, assignedTo: ids.thirdMember })).status).toBe(200);
    const task = await t.run(async (ctx) => ctx.db.get(taskId));
    expect(task?.assigneeIds).toEqual([ids.thirdMember]);
    expect(await scheduledEvents(t)).toContain("task.assigned");
  });
});

describe("revisão: mensagens e BANT", () => {
  test("sem limit devolve até 500 (compatível com o cliente antigo), no formato paginado", async () => {
    const { ids, get } = await seed(7);
    const body = await (await get(`/api/v1/conversations/messages?conversationId=${ids.a.conversationId}`)).json();
    expect(body.messages.map((m: { content: string }) => m.content)).toEqual(["msg-0", "msg-1", "msg-2", "msg-3", "msg-4", "msg-5", "msg-6"]);
    expect(body.hasMore).toBe(false);
  });

  test("cursor inválido = 400 (guarda por leitura: o convex-test não lança com cursor desconhecido, o Convex real lança)", () => {
    const read = (f: string) => readFileSync(path.join(__dirname, f), "utf8");
    const query = read("conversations.ts").slice(read("conversations.ts").indexOf("export const internalGetMessagesPage"));
    expect(query.slice(0, 2500)).toMatch(
      /catch \(error\) \{[\s\S]*?if \(args\.cursor && isPaginationCursorError\(error\)\) return "invalid_cursor";\s*throw error;/
    );
    // Só erro de cursor vira 400; o resto (limite de leitura, falha interna) é relançado.
    expect(isPaginationCursorError(new Error("Uncaught Error: Invalid cursor: expected ..."))).toBe(true);
    expect(isPaginationCursorError(new Error("InvalidCursor"))).toBe(true);
    expect(isPaginationCursorError(new Error("Too many bytes read in a single function execution"))).toBe(false);
    expect(isPaginationCursorError(new Error("Could not read messages"))).toBe(false);
    expect(isPaginationCursorError(undefined)).toBe(false);
    const router = read("router.ts");
    expect(router).toMatch(/if \(page === "invalid_cursor"\) return errorResponse\("Invalid cursor: use nextCursor from the previous page", 400\)/);
  });

  test("qualification null = ausente; só BANT dispara só lead.qualification_updated", async () => {
    const { t, ids, post } = await seed();
    expect((await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: null, title: "novo" })).status).toBe(200);
    expect((await scheduledEvents(t)).filter((e) => e === "lead.updated")).toHaveLength(1);
    expect((await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: { budget: true } })).status).toBe(200);
    const after = await scheduledEvents(t);
    expect(after.filter((e) => e === "lead.updated")).toHaveLength(1);
    expect(after.filter((e) => e === "lead.qualification_updated")).toHaveLength(1);
  });
});

describe("revisão: mensagens fora da carteira", () => {
  test("chave de corretor restrito não lê a conversa de outro = 404", async () => {
    const t = trackT(convexTest(schema, modules));
    const KEY_B = "hnb_test_mcp_defects_scope_b";
    const conv = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Corretores", slug: "org-scope", createdAt: now, updatedAt: now,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: true } },
      } as any);
      const mk = async (name: string) =>
        await ctx.db.insert("teamMembers", {
          organizationId, name, role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
        });
      const A = await mk("A");
      const B = await mk("B");
      await ctx.db.insert("apiKeys", { organizationId, teamMemberId: B, name: "b", keyHash: await sha256Hex(KEY_B), isActive: true, createdAt: now });
      const chA = await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName: "A", status: "active", ownerMemberIds: [A], createdAt: now, updatedAt: now,
      } as any);
      const boardId = await ctx.db.insert("boards", { organizationId, name: "F", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
      const stageId = await ctx.db.insert("stages", {
        organizationId, boardId, name: "N", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
      });
      const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "C", tags: [], createdAt: now, updatedAt: now });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "do A", contactId, channelConfigId: chA, boardId, stageId, value: 1, currency: "BRL", priority: "medium",
        temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", assignedTo: A, lastActivityAt: now, createdAt: now, updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", channelConfigId: chA, status: "active", lastMessageAt: now, messageCount: 1, createdAt: now, updatedAt: now,
      } as any);
      await ctx.db.insert("messages", {
        organizationId, conversationId, leadId, direction: "inbound", senderType: "contact", content: "SEGREDO", contentType: "text", isInternal: false, createdAt: now,
      } as any);
      return conversationId;
    });
    const res = await t.fetch(`/api/v1/conversations/messages?conversationId=${conv}`, { method: "GET", headers: { "X-API-Key": KEY_B } });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("SEGREDO");
  });
});
