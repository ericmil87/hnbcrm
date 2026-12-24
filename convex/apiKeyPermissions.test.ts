/// <reference types="vite/client" />
/**
 * Rodada de segurança da API, frente K (P0-3, P1-1, P1-3, P2-1, P2-2, P2-3).
 *
 * - Nível das rotas de escrita: leads/atividades = `leads: edit_own`, envio e handoff = `inbox: reply`,
 *   tarefas = `tasks: edit_own` (leitura segue `view_own`). Chave/membro só de leitura = 403, nada gravado.
 * - "Próprio × de todos" (`lib/recordAccess`): `edit_own` escreve no próprio; no de outro só papéis cujo padrão
 *   já é `edit_own` (agent, ai: compatibilidade de produção); `edit_all` escreve em todos.
 * - Permissões efetivas = chave ∩ membro; presets; projeção da chave sem hash; criar exige `apiKeys: manage`.
 * - `actsAs` (agente × pessoa) e `isAgentActor`; `relation` recusado para chave agente.
 * - `GET /api/v1/me` e a projeção reduzida de `/team-members`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";
import {
  effectiveKeyPermissions,
  intersectPermissions,
  isReadOnlyPermissions,
  isSubsetOf,
  presetPermissions,
  withoutDisabledModules,
} from "./lib/apiKeyModel";
import { isAgentActor } from "./lib/agentActor";
import { OTHERS_RECORD_DENIED, recordEditVerdict } from "./lib/recordAccess";
import {
  API_KEY_ABOVE_CREATOR_ERROR,
  API_KEY_ABOVE_MEMBER_ERROR,
  API_KEY_AI_PERSON_ERROR,
  API_KEY_OTHER_MEMBER_ERROR,
  API_KEY_PERSON_ERROR,
} from "./apiKeys";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 12, 15, 0);
const KEY = (name: string) => `hnb_test_k_perm_${name}_0001`;

const READ_ONLY_MEMBER: Permissions = {
  leads: "view_all", contacts: "view", inbox: "view_all", tasks: "view_all", reports: "view",
  team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "view", agenda: "view_all", catalog: "view",
};

let t: TestConvex<typeof schema>;

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

type Seed = Awaited<ReturnType<typeof seed>>;

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org K", slug: "org-k", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent" | "ai", permissions?: Permissions) => {
      const userId = role === "ai" ? undefined : await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      return await ctx.db.insert("teamMembers", {
        organizationId, ...(userId ? { userId } : {}), name, ...(role === "ai" ? {} : { email: `${name.toLowerCase()}@example.test` }),
        role, type: role === "ai" ? "ai" : "human", status: "active", ...(permissions ? { permissions } : {}), createdAt: now, updatedAt: now,
      });
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const agent = await mk("Atendente", "agent");
    const ai = await mk("Robo", "ai");
    const reader = await mk("Leitor", "agent", READ_ONLY_MEMBER);
    // Gerente rebaixado DE PROPÓSITO para edit_own (só os próprios).
    const narrow = await mk("Restrito", "manager", { ...DEFAULT_PERMISSIONS.manager, leads: "edit_own", tasks: "edit_own" });
    const keys: Record<string, Id<"apiKeys">> = {};
    const addKey = async (name: string, member: Id<"teamMembers">, extra: Record<string, unknown> = {}) => {
      keys[name] = await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: member, name, keyHash: await sha256Hex(KEY(name)), isActive: true, createdAt: now, ...extra,
      } as never);
    };
    await addKey("admin", admin);
    await addKey("manager", manager);
    await addKey("agent", agent);
    await addKey("ai", ai);
    await addKey("reader", reader);
    await addKey("narrow", narrow);
    // Chave de admin com preset "atendimento" gravado: edit_own por cima de quem edita tudo.
    await addKey("adminAttendance", admin, { permissions: presetPermissions("attendance", { role: "admin" }) });
    // Chave ACIMA do membro (gravada à mão): não amplia.
    await addKey("readerAsAdmin", reader, { permissions: DEFAULT_PERMISSIONS.admin });
    await addKey("agentAsAgent", agent, { actsAs: "agent" });
    // Admin humano com chave que age como agente: tem campaigns:full, mas não dá aceites de pessoa.
    await addKey("adminAsAgent", admin, { actsAs: "agent" });
    await addKey("agentAsPerson", agent, { actsAs: "person" });

    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageA = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const stageB = await ctx.db.insert("stages", { organizationId, boardId, name: "Contato", color: "#6366f1", order: 1, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now });
    const mkLead = (title: string, assignedTo?: Id<"teamMembers">) =>
      ctx.db.insert("leads", {
        organizationId, title, contactId, boardId, stageId: stageA, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
        ...(assignedTo ? { assignedTo } : {}),
      });
    const leadOfNarrow = await mkLead("do restrito", narrow);
    const leadOfAgent = await mkLead("do atendente", agent);
    const leadQueue = await mkLead("na fila");
    const mkTask = (title: string, owner: Id<"teamMembers">) =>
      ctx.db.insert("tasks", {
        organizationId, title, type: "task", status: "pending", priority: "medium", createdBy: owner, assignedTo: owner, assigneeIds: [owner],
        searchText: title, createdAt: now, updatedAt: now,
      } as never);
    const taskOfNarrow = await mkTask("tarefa do restrito", narrow);
    const taskOfAgent = await mkTask("tarefa do atendente", agent);
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId: leadOfAgent, channel: "whatsapp", status: "active", messageCount: 0, createdAt: now, updatedAt: now,
    } as never);
    return {
      organizationId, admin, manager, agent, ai, reader, narrow, keys, boardId, stageA, stageB, contactId,
      leadOfNarrow, leadOfAgent, leadQueue, taskOfNarrow, taskOfAgent, conversationId,
    };
  });
}

type Json = Record<string, any>;
/** `/me` com o módulo Catálogo desligado não traz a categoria. */
const noCatalog = ({ catalog: _c, ...rest }: Permissions) => rest;
async function call(key: string, method: "GET" | "POST", path: string, body?: unknown) {
  const resp = await t.fetch(path, {
    method,
    headers: { "X-API-Key": KEY(key), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await resp.text();
  let json: Json = {};
  try {
    json = JSON.parse(text);
  } catch {
    /* vazio */
  }
  return { status: resp.status, json };
}
const post = (key: string, path: string, body: unknown) => call(key, "POST", path, body);
const get = (key: string, path: string) => call(key, "GET", path);
const leadTitle = (id: Id<"leads">) => t.run(async (ctx) => (await ctx.db.get(id))?.title);
const taskTitle = (id: Id<"tasks">) => t.run(async (ctx) => (await ctx.db.get(id))?.title);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
});

describe("modelo puro (lib/apiKeyModel, lib/agentActor, lib/recordAccess)", () => {
  test("interseção = menor nível por categoria; chave sem permissões = as do membro", () => {
    const i = intersectPermissions(DEFAULT_PERMISSIONS.admin, DEFAULT_PERMISSIONS.agent);
    expect(i).toEqual(DEFAULT_PERMISSIONS.agent);
    expect(effectiveKeyPermissions({ role: "agent" }, undefined)).toEqual(DEFAULT_PERMISSIONS.agent);
    expect(effectiveKeyPermissions({ role: "agent" }, DEFAULT_PERMISSIONS.admin)).toEqual(DEFAULT_PERMISSIONS.agent);
    expect(effectiveKeyPermissions({ role: "admin" }, { ...DEFAULT_PERMISSIONS.admin, leads: "view_own" }).leads).toBe("view_own");
    // chave legada sem agenda: deriva de tasks antes do cruzamento
    const legacy = { ...DEFAULT_PERMISSIONS.admin } as Record<string, string>;
    delete legacy.agenda;
    expect(effectiveKeyPermissions({ role: "admin" }, legacy).agenda).toBeDefined();
    // chave legada sem catalog: sai do `settings` da chave, sempre no teto do membro
    delete legacy.catalog;
    expect(effectiveKeyPermissions({ role: "admin" }, legacy).catalog).toBe("manage");
    expect(effectiveKeyPermissions({ role: "agent" }, legacy).catalog).toBe("edit_own");
    // sem `settings: manage` a chave antiga só lê, e só se o membro lê
    const readOnlyLegacy = { ...legacy, settings: "none" };
    expect(effectiveKeyPermissions({ role: "admin" }, readOnlyLegacy).catalog).toBe("view");
    expect(effectiveKeyPermissions({ role: "agent" }, readOnlyLegacy).catalog).toBe("view");
    const noCatalogMember = { role: "agent", permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "none" } };
    expect(effectiveKeyPermissions(noCatalogMember, readOnlyLegacy).catalog).toBe("none");
    expect(isSubsetOf(DEFAULT_PERMISSIONS.agent, DEFAULT_PERMISSIONS.manager)).toBe(true);
    expect(isSubsetOf(DEFAULT_PERMISSIONS.admin, DEFAULT_PERMISSIONS.manager)).toBe(false);
  });

  test("presets: somente leitura não escreve nada e nunca passa do membro; atendimento não gerencia", () => {
    for (const role of ["admin", "manager", "agent", "ai"] as const) {
      const ro = presetPermissions("readOnly", { role })!;
      expect(isReadOnlyPermissions(ro), role).toBe(true);
      expect(isSubsetOf(ro, DEFAULT_PERMISSIONS[role]), role).toBe(true);
      const att = presetPermissions("attendance", { role })!;
      expect(isSubsetOf(att, DEFAULT_PERMISSIONS[role]), role).toBe(true);
      expect(att.apiKeys).toBe("none");
      expect(att.settings).toBe("none");
      expect(presetPermissions("member", { role })).toBeUndefined();
    }
    expect(isReadOnlyPermissions(DEFAULT_PERMISSIONS.agent)).toBe(false);
  });

  test("isAgentActor: membro IA sempre; humano só com actsAs agent (chave antiga = pessoa)", () => {
    expect(isAgentActor({ member: { type: "ai" } })).toBe(true);
    expect(isAgentActor({ member: { type: "ai" }, apiKey: { actsAs: "person" } })).toBe(true);
    expect(isAgentActor({ member: { type: "human" } })).toBe(false);
    expect(isAgentActor({ member: { type: "human" }, apiKey: {} })).toBe(false);
    expect(isAgentActor({ member: { type: "human" }, apiKey: { actsAs: "agent" } })).toBe(true);
    expect(isAgentActor({ member: { type: "human" }, apiKey: { actsAs: "person" } })).toBe(false);
  });

  test("recordEditVerdict: view = nível; edit_own próprio ok; de outro só papel legado; edit_all tudo", () => {
    const v = (role: string, leads: string, isOwn: boolean) =>
      recordEditVerdict({ member: { role }, permissions: { ...DEFAULT_PERMISSIONS.agent, leads } as Permissions, category: "leads", isOwn });
    expect(v("agent", "view_all", true)).toEqual({ ok: false, reason: "level" });
    expect(v("manager", "edit_own", true)).toEqual({ ok: true });
    expect(v("manager", "edit_own", false)).toEqual({ ok: false, reason: "others" });
    expect(v("admin", "edit_own", false)).toEqual({ ok: false, reason: "others" });
    expect(v("agent", "edit_own", false)).toEqual({ ok: true });
    expect(v("ai", "edit_own", false)).toEqual({ ok: true });
    expect(v("manager", "edit_all", false)).toEqual({ ok: true });
  });
});

describe("P0-3: nível das rotas de escrita", () => {
  test("membro só de leitura: toda escrita de lead, atividade, envio, handoff e tarefa = 403; nada muda", async () => {
    const s = await seed();
    const cases: Array<[string, Json]> = [
      ["/api/v1/leads/update", { leadId: s.leadQueue, title: "x" }],
      ["/api/v1/leads/move-stage", { leadId: s.leadQueue, stageId: s.stageB }],
      ["/api/v1/leads/assign", { leadId: s.leadQueue, assignedTo: s.reader }],
      ["/api/v1/activities", { leadId: s.leadQueue, type: "note", content: "x" }],
      ["/api/v1/leads/handoff", { leadId: s.leadQueue, reason: "x" }],
      ["/api/v1/conversations/send", { conversationId: s.conversationId, content: "oi" }],
      ["/api/v1/tasks/create", { title: "nova" }],
      ["/api/v1/tasks/update", { taskId: s.taskOfAgent, title: "x" }],
      ["/api/v1/tasks/complete", { taskId: s.taskOfAgent }],
      ["/api/v1/tasks/comments/add", { taskId: s.taskOfAgent, content: "x" }],
    ];
    for (const key of ["reader", "readerAsAdmin"]) {
      for (const [path, body] of cases) {
        const r = await post(key, path, body);
        expect(r.status, `${key} ${path}`).toBe(403);
      }
    }
    // leitura segue liberada
    expect((await get("reader", "/api/v1/leads")).status).toBe(200);
    expect((await get("reader", "/api/v1/tasks")).status).toBe(200);
    expect(await leadTitle(s.leadQueue)).toBe("na fila");
    const counts = await t.run(async (ctx) => ({
      tasks: (await ctx.db.query("tasks").collect()).length,
      activities: (await ctx.db.query("activities").collect()).length,
      messages: (await ctx.db.query("messages").collect()).length,
      handoffs: (await ctx.db.query("handoffs").collect()).length,
    }));
    expect(counts).toEqual({ tasks: 2, activities: 0, messages: 0, handoffs: 0 });
  });

  test("edit_own (rebaixado de propósito): escreve no próprio e na fila; no de outro = 403", async () => {
    const s = await seed();
    expect((await post("narrow", "/api/v1/leads/update", { leadId: s.leadOfNarrow, title: "meu" })).status).toBe(200);
    expect((await post("narrow", "/api/v1/leads/update", { leadId: s.leadQueue, title: "fila" })).status).toBe(200);
    const other = await post("narrow", "/api/v1/leads/update", { leadId: s.leadOfAgent, title: "alheio" });
    expect(other.status).toBe(403);
    expect(other.json.error).toBe(OTHERS_RECORD_DENIED);
    expect((await post("narrow", "/api/v1/leads/move-stage", { leadId: s.leadOfAgent, stageId: s.stageB })).status).toBe(403);
    expect((await post("narrow", "/api/v1/leads/assign", { leadId: s.leadOfAgent, assignedTo: s.narrow })).status).toBe(403);
    expect((await post("narrow", "/api/v1/activities", { leadId: s.leadOfAgent, type: "note", content: "x" })).status).toBe(403);
    expect(await leadTitle(s.leadOfAgent)).toBe("do atendente");
    expect(await leadTitle(s.leadOfNarrow)).toBe("meu");

    expect((await post("narrow", "/api/v1/tasks/update", { taskId: s.taskOfNarrow, title: "minha" })).status).toBe(200);
    expect((await post("narrow", "/api/v1/tasks/update", { taskId: s.taskOfAgent, title: "alheia" })).status).toBe(403);
    expect((await post("narrow", "/api/v1/tasks/complete", { taskId: s.taskOfAgent })).status).toBe(403);
    expect((await post("narrow", "/api/v1/tasks/delete", { taskId: s.taskOfAgent })).status).toBe(403);
    expect(await taskTitle(s.taskOfAgent)).toBe("tarefa do atendente");
    expect(await taskTitle(s.taskOfNarrow)).toBe("minha");
    expect((await post("narrow", "/api/v1/tasks/create", { title: "nova" })).status).toBe(201);
  });

  test("chave com preset atendimento sobre um admin: edit_own vale (de outro = 403)", async () => {
    const s = await seed();
    expect((await post("adminAttendance", "/api/v1/leads/update", { leadId: s.leadOfAgent, title: "x" })).status).toBe(403);
    expect((await post("adminAttendance", "/api/v1/leads/update", { leadId: s.leadQueue, title: "fila" })).status).toBe(200);
    expect((await post("admin", "/api/v1/leads/update", { leadId: s.leadOfAgent, title: "admin" })).status).toBe(200);
  });

  test("compatibilidade: papéis padrão (agent, ai, manager, admin) seguem escrevendo no de colegas", async () => {
    const s = await seed();
    for (const key of ["agent", "ai", "manager", "admin"]) {
      const r = await post(key, "/api/v1/leads/update", { leadId: s.leadOfNarrow, title: `por ${key}` });
      expect(r.status, key).toBe(200);
      expect(await leadTitle(s.leadOfNarrow)).toBe(`por ${key}`);
      const tsk = await post(key, "/api/v1/tasks/update", { taskId: s.taskOfNarrow, title: `por ${key}` });
      expect(tsk.status, key).toBe(200);
      expect((await post(key, "/api/v1/activities", { leadId: s.leadOfNarrow, type: "note", content: key })).status, key).toBe(201);
    }
  });

  test("app: a mesma regra nas mutations públicas (updateLead e updateTask)", async () => {
    const s = await seed();
    const asUser = async (member: Id<"teamMembers">) => {
      const userId = await t.run(async (ctx) => (await ctx.db.get(member))!.userId!);
      return t.withIdentity({ subject: `${userId}|s1` });
    };
    const narrow = await asUser(s.narrow);
    await expect(narrow.mutation(api.leads.updateLead, { leadId: s.leadOfAgent, title: "x" })).rejects.toThrow(OTHERS_RECORD_DENIED);
    await narrow.mutation(api.leads.updateLead, { leadId: s.leadOfNarrow, title: "app" });
    expect(await leadTitle(s.leadOfNarrow)).toBe("app");
    await expect(narrow.mutation(api.tasks.updateTask, { taskId: s.taskOfAgent, title: "x" })).rejects.toThrow(OTHERS_RECORD_DENIED);
    const reader = await asUser(s.reader);
    await expect(reader.mutation(api.leads.updateLead, { leadId: s.leadQueue, title: "x" })).rejects.toThrow(/Permissão insuficiente/);
    const agent = await asUser(s.agent);
    await agent.mutation(api.leads.updateLead, { leadId: s.leadOfNarrow, title: "colega" });
    expect(await leadTitle(s.leadOfNarrow)).toBe("colega");
  });
});

describe("P2-3: apiKeyId na auditoria", () => {
  test("apagar lead e tarefa pela REST grava o apiKeyId", async () => {
    const s = await seed();
    expect((await post("admin", "/api/v1/tasks/delete", { taskId: s.taskOfAgent })).status).toBe(200);
    expect((await post("admin", "/api/v1/leads/delete", { leadId: s.leadQueue })).status).toBe(200);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    const del = audits.filter((l) => l.action === "delete" && (l.entityType === "task" || l.entityType === "lead"));
    expect(del.length).toBeGreaterThanOrEqual(2);
    for (const l of del) expect((l.metadata as Json)?.apiKeyId, l.entityType).toBe(s.keys.admin);
  });
});

describe("contato: relation é aceite só de pessoa", () => {
  test("chave agente (IA ou humano actsAs agent) = 403; humano legado e actsAs person mudam", async () => {
    const s = await seed();
    for (const key of ["ai", "agentAsAgent"]) {
      const r = await post(key, "/api/v1/contacts/update", { contactId: s.contactId, relation: "supplier" });
      expect(r.status, key).toBe(403);
    }
    expect(await t.run(async (ctx) => (await ctx.db.get(s.contactId))?.relation ?? "nenhum")).toBe("nenhum");
    expect((await post("agentAsPerson", "/api/v1/contacts/update", { contactId: s.contactId, relation: "supplier" })).status).toBe(200);
    expect((await post("agent", "/api/v1/contacts/update", { contactId: s.contactId, relation: "customer" })).status).toBe(200);
    // sem relation, a chave agente segue editando o contato
    expect((await post("ai", "/api/v1/contacts/update", { contactId: s.contactId, firstName: "Novo" })).status).toBe(200);
  });
});

describe("GET /api/v1/me e /team-members", () => {
  test("/me: contrato sem e-mail nem hash; permissões efetivas; actsAs efetivo", async () => {
    const s = await seed();
    const ai = await get("ai", "/api/v1/me");
    expect(ai.status).toBe(200);
    expect(Object.keys(ai.json).sort()).toEqual(["eventFeed", "key", "limits", "member", "organization", "permissions"]);
    expect(ai.json.eventFeed).toEqual({ enabled: false });
    expect(ai.json.organization).toMatchObject({
      id: s.organizationId, name: "Org K", slug: "org-k", timezone: "America/Sao_Paulo", defaultCountryCode: "55",
      modules: [], agenda: { aiBookingMode: "off", aiChangesEnabled: false },
    });
    expect(ai.json.member).toEqual({ id: s.ai, name: "Robo", type: "ai", role: "ai" });
    expect(ai.json.key).toMatchObject({ name: "ai", actsAs: "agent", expiresAt: null, readOnly: false, hasOwnPermissions: false });
    expect(ai.json.permissions).toEqual(noCatalog(DEFAULT_PERMISSIONS.ai));
    expect(ai.json.limits).toEqual({ requestsPerMinute: 300, windowSeconds: 60 });
    const text = JSON.stringify(ai.json);
    expect(text).not.toMatch(/@example\.test|keyHash|rateWindow/);

    expect((await get("agent", "/api/v1/me")).json.key.actsAs).toBe("person"); // chave antiga de humano
    expect((await get("agentAsAgent", "/api/v1/me")).json.key.actsAs).toBe("agent");
    const capped = await get("readerAsAdmin", "/api/v1/me");
    expect(capped.json.permissions).toEqual(noCatalog(READ_ONLY_MEMBER));
    expect(capped.json.key).toMatchObject({ readOnly: true, hasOwnPermissions: true });
    expect((await call("nope", "GET", "/api/v1/me")).status).toBe(401);
  });

  test("categoria catalog: só aparece com o módulo ligado, e desligada não conta como escrita", async () => {
    const s = await seed();
    // Membro só de leitura gravado ANTES da categoria: resolve `edit_own` (padrão do papel), que não pode valer com o módulo off.
    const { catalog: _c, ...stored } = READ_ONLY_MEMBER;
    await t.run((ctx) => ctx.db.patch(s.reader, { permissions: stored }));
    const off = await get("reader", "/api/v1/me");
    expect(off.json.permissions).not.toHaveProperty("catalog");
    expect(off.json.key.readOnly).toBe(true);
    expect((await call("reader", "POST", "/api/v1/tasks/create", { title: "nova" })).status).toBe(403);
    expect(withoutDisabledModules(DEFAULT_PERMISSIONS.admin, { catalog: false }).catalog).toBe("none");

    await t.run((ctx) =>
      ctx.db.patch(s.organizationId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } } }),
    );
    expect((await get("ai", "/api/v1/me")).json.permissions).toEqual(DEFAULT_PERMISSIONS.ai);
    // Personalizado sem a chave `catalog`: só vê, então a chave segue de leitura com o módulo ligado.
    const on = await get("reader", "/api/v1/me");
    expect([on.json.permissions.catalog, on.json.key.readOnly]).toEqual(["view", true]);
  });

  test("/me: agenda reflete a política (propose padrão; auto sem aceite = propose)", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { scheduling: true } } });
    });
    expect((await get("ai", "/api/v1/me")).json.organization.agenda.aiBookingMode).toBe("propose");
    await t.run((ctx) => ctx.db.insert("schedSettings", { organizationId: s.organizationId, ai: { book: "auto", changeToolsEnabled: true }, updatedAt: NOW } as never));
    const me = await get("ai", "/api/v1/me");
    expect(me.json.organization.modules).toContain("scheduling");
    expect(me.json.organization.agenda).toEqual({ aiBookingMode: "propose", aiChangesEnabled: true });
  });

  test("/team-members: sem team:view = projeção reduzida; com team:view = completo", async () => {
    await seed();
    const reduced = await get("agent", "/api/v1/team-members");
    expect(reduced.status).toBe(200);
    for (const m of reduced.json.members) {
      expect(Object.keys(m).every((k) => ["_id", "name", "type", "role", "status", "removed"].includes(k)), JSON.stringify(m)).toBe(true);
    }
    expect(JSON.stringify(reduced.json)).not.toMatch(/@example\.test|permissions/);
    const full = await get("manager", "/api/v1/team-members");
    expect(JSON.stringify(full.json)).toMatch(/@example\.test/);
  });
});

describe("criar e listar chaves (P1-3, P2-1, P2-2)", () => {
  const insert = (s: Seed, args: Record<string, unknown>) =>
    t.mutation(internal.apiKeys.insertApiKey, {
      organizationId: s.organizationId, teamMemberId: s.agent, name: "nova", keyHash: `h-${Math.random()}`, actorId: s.admin, ...args,
    } as never);

  test("chave com permissões sem `catalog` é criada mesmo para membro com o catálogo cortado, e não o ganha", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.agent, { permissions: { ...DEFAULT_PERMISSIONS.agent, catalog: "none" } }));
    const { catalog: _c, ...requested } = DEFAULT_PERMISSIONS.agent;
    const id = await insert(s, { teamMemberId: s.agent, permissions: requested });
    expect((await t.run((ctx) => ctx.db.get(id)))!.permissions!.catalog).toBe("none");
  });

  test("preset, subconjunto, quem cria para quem e actsAs", async () => {
    const s = await seed();
    const ro = await insert(s, { preset: "readOnly" });
    const roDoc = await t.run((ctx) => ctx.db.get(ro));
    expect(isReadOnlyPermissions(roDoc!.permissions as Permissions)).toBe(true);
    expect(roDoc!.actsAs).toBe("agent"); // humano: agente por padrão
    expect(roDoc!.createdBy).toBe(s.admin);

    await expect(insert(s, { permissions: DEFAULT_PERMISSIONS.admin })).rejects.toThrow(API_KEY_ABOVE_MEMBER_ERROR);
    // só admin cria chave para OUTRO membro (pessoa ou IA); gerente (apiKeys: manage) só a própria
    await expect(insert(s, { teamMemberId: s.admin, actorId: s.manager })).rejects.toThrow(API_KEY_OTHER_MEMBER_ERROR);
    await expect(insert(s, { teamMemberId: s.ai, actorId: s.manager })).rejects.toThrow(API_KEY_OTHER_MEMBER_ERROR);
    await expect(insert(s, { teamMemberId: s.ai, actorId: s.narrow })).rejects.toThrow(API_KEY_OTHER_MEMBER_ERROR);
    expect(await insert(s, { teamMemberId: s.manager, actorId: s.manager })).toBeDefined();
    // sem apiKeys: manage = recusa
    await expect(insert(s, { actorId: s.agent })).rejects.toThrow(/Permissão insuficiente/);

    await expect(insert(s, { teamMemberId: s.ai, actsAs: "person" })).rejects.toThrow(API_KEY_AI_PERSON_ERROR);
    await expect(insert(s, { actsAs: "person", confirmActsAsPerson: true })).rejects.toThrow(API_KEY_PERSON_ERROR); // admin para o atendente
    await expect(insert(s, { teamMemberId: s.admin, actsAs: "person" })).rejects.toThrow(API_KEY_PERSON_ERROR); // sem aceite
    const mine = await insert(s, { teamMemberId: s.admin, actsAs: "person", confirmActsAsPerson: true });
    const mineDoc = await t.run((ctx) => ctx.db.get(mine));
    expect(mineDoc!.permissions).toBeUndefined(); // "completo do membro" sem retrato só na própria chave
    const audit = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((l) => l.entityId === mine));
    expect(audit).toMatchObject({ severity: "high", action: "create" });
    expect(audit!.metadata).toMatchObject({ actsAs: "person", preset: "member", snapshot: false, actsAsPersonAck: { by: s.admin, at: NOW } });
  });

  test("chave criada para outro membro grava o retrato e não cresce quando o membro é promovido", async () => {
    const s = await seed();
    const keyHash = await sha256Hex(KEY("forAgent"));
    const id = await insert(s, { teamMemberId: s.agent, keyHash, name: "forAgent" });
    const doc = await t.run((ctx) => ctx.db.get(id));
    expect(doc!.permissions).toEqual(DEFAULT_PERMISSIONS.agent); // preset "member" ∩ membro ∩ criador
    await t.run((ctx) => ctx.db.patch(s.agent, { role: "admin" }));
    const me = await get("forAgent", "/api/v1/me");
    expect(me.json.permissions).toEqual(noCatalog(DEFAULT_PERMISSIONS.agent));
    expect(me.json.key.hasOwnPermissions).toBe(true);
    // e acompanha para baixo: membro rebaixado rebaixa a chave
    await t.run((ctx) => ctx.db.patch(s.agent, { role: "agent", permissions: READ_ONLY_MEMBER }));
    expect((await get("forAgent", "/api/v1/me")).json.permissions).toEqual(noCatalog(READ_ONLY_MEMBER));
  });

  test("retrato limitado por quem cria: admin com permissões reduzidas não dá à chave mais do que tem", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.admin, { permissions: { ...DEFAULT_PERMISSIONS.admin, leads: "view_all" } }));
    const id = await insert(s, { teamMemberId: s.manager });
    const doc = await t.run((ctx) => ctx.db.get(id));
    expect(doc!.permissions!.leads).toBe("view_all");
    expect(doc!.permissions!.inbox).toBe("full");
  });

  test("criador removido derruba a chave que criou para outro (401); a própria e as antigas seguem", async () => {
    const s = await seed();
    await insert(s, { teamMemberId: s.agent, keyHash: await sha256Hex(KEY("byAdmin")), name: "byAdmin" });
    await insert(s, { teamMemberId: s.manager, actorId: s.manager, keyHash: await sha256Hex(KEY("ownMgr")), name: "ownMgr" });
    expect((await get("byAdmin", "/api/v1/me")).status).toBe(200);
    await t.run((ctx) => ctx.db.patch(s.admin, { removedAt: NOW }));
    const dead = await get("byAdmin", "/api/v1/me");
    expect(dead.status).toBe(401);
    expect(dead.json.error).toBe((await call("nope", "GET", "/api/v1/me")).json.error);
    expect((await get("ownMgr", "/api/v1/me")).status).toBe(200);
    expect((await get("agent", "/api/v1/me")).status).toBe(200); // chave antiga sem createdBy
  });

  test("listagem sem keyHash nem estado do limite; verifyKeyManager exige apiKeys:manage", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.keys.admin, { rateWindowStart: NOW, rateWindowCount: 3 }));
    const userOf = async (m: Id<"teamMembers">) => (await t.run(async (ctx) => (await ctx.db.get(m))!.userId!));
    const admin = t.withIdentity({ subject: `${await userOf(s.admin)}|s1` });
    for (const list of [
      await admin.query(api.apiKeys.getApiKeys, { organizationId: s.organizationId }),
      await admin.query(api.apiKeys.listApiKeysWithMembers, { organizationId: s.organizationId }),
    ]) {
      expect(list.length).toBeGreaterThan(0);
      for (const k of list) {
        expect(k).not.toHaveProperty("keyHash");
        expect(k).not.toHaveProperty("rateWindowStart");
        expect(k).not.toHaveProperty("rateWindowCount");
      }
    }
    const listed = await admin.query(api.apiKeys.getApiKeys, { organizationId: s.organizationId });
    expect(listed.find((k) => k._id === s.keys.readerAsAdmin)?.readOnly).toBe(true);
    expect(listed.find((k) => k._id === s.keys.agent)?.readOnly).toBe(false);

    expect(await admin.query(internal.apiKeys.verifyKeyManager, { organizationId: s.organizationId })).toEqual({ _id: s.admin });
    const manager = t.withIdentity({ subject: `${await userOf(s.manager)}|s1` });
    expect(await manager.query(internal.apiKeys.verifyKeyManager, { organizationId: s.organizationId })).toEqual({ _id: s.manager });
    const agent = t.withIdentity({ subject: `${await userOf(s.agent)}|s1` });
    expect(await agent.query(internal.apiKeys.verifyKeyManager, { organizationId: s.organizationId })).toBeNull();
  });
});

// Lançar campanha com chave agente de humano: campaignsApi.test.ts ("chave de humano (admin) com actsAs agent").

describe("comentário em tarefa é colaboração (decisão fixada)", () => {
  test("edit_own comenta na tarefa de um colega; só leitura não comenta", async () => {
    const s = await seed();
    const ok = await post("narrow", "/api/v1/tasks/comments/add", { taskId: s.taskOfAgent, content: "posso ajudar" });
    expect(ok.status).toBe(201);
    expect((await post("reader", "/api/v1/tasks/comments/add", { taskId: s.taskOfAgent, content: "x" })).status).toBe(403);
  });
});
