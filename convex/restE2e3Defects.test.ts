/// <reference types="vite/client" />
/**
 * Defeitos do E2E-3 da REST/MCP (12/12/2026), um bloco por defeito:
 * 1. cursor inválido = 400 `invalid_cursor` em toda lista (antes 200 vazio com `hasMore:false`);
 * 2. `POST /api/v1/files/delete` (as rotas com `:id` nunca casaram no router do Convex);
 * 3. chave somente leitura não grava (o PUT de preferências escapava);
 * 4. `send-template` com conversa de outra org = 404 no formato padrão;
 * 7. id malformado em evento/agendamento/fechamento = 400 dizendo o campo.
 * (5 e 6, agenda com chave agente, ficam em `schedulingRest.test.ts`; 8, mensagem do teto no MCP, em `mcpClient.test.ts`.)
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { isRestCursorError, isValidRestCursor, INVALID_CURSOR_CODE } from "./lib/restCursor";
import { encodeSyncCursor } from "./lib/syncUpdated";
import { FILE_IN_SENT_MESSAGE } from "./files";
import { READ_ONLY_KEY_DENIED_MESSAGE } from "./router";
import { presetPermissions } from "./lib/apiKeyModel";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_e2e3_admin_0001";
const OTHER_KEY = "hnb_test_e2e3_other_0002";
const READONLY_KEY = "hnb_test_e2e3_readonly_0003";
const NOINBOX_KEY = "hnb_test_e2e3_noinbox_0004";
const OWNONLY_KEY = "hnb_test_e2e3_ownonly_0005";
const NOW = Date.UTC(2026, 11, 12, 15);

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
    const mkOrg = async (slug: string, key: string) => {
      const organizationId = await ctx.db.insert("organizations", {
        name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
      });
      const adminId = await ctx.db.insert("teamMembers", {
        organizationId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      const apiKeyId = await ctx.db.insert("apiKeys", {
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
      const mkLead = (title: string, assignedTo?: Id<"teamMembers">) =>
        ctx.db.insert("leads", {
          organizationId, title, contactId, boardId, stageId, value: 100, currency: "BRL",
          priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
          lastActivityAt: now, createdAt: now, updatedAt: now, ...(assignedTo ? { assignedTo } : {}),
        });
      const leadId = await mkLead("Lead 1");
      await mkLead("Lead 2");
      await mkLead("Lead 3");
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "whatsapp", status: "active", lastMessageAt: now,
        messageCount: 0, createdAt: now, updatedAt: now,
      } as any);
      return { organizationId, adminId, apiKeyId, leadId, contactId, conversationId, boardId, stageId };
    };
    const a = await mkOrg("org-a", KEY);
    const b = await mkOrg("org-b", OTHER_KEY);
    const keyWith = async (key: string, permissions: any) =>
      ctx.db.insert("apiKeys", {
        organizationId: a.organizationId, teamMemberId: a.adminId, name: key, keyHash: await sha256Hex(key), isActive: true,
        createdAt: now, permissions,
      });
    await keyWith(READONLY_KEY, presetPermissions("readOnly", { role: "admin" }));
    // Edita leads (edit_all) mas não lê o inbox: anexo de mensagem fica de fora (404).
    await keyWith(NOINBOX_KEY, { ...presetPermissions("readOnly", { role: "admin" }), leads: "edit_all", inbox: "none" });
    // Só `edit_own` em leads sobre um ADMIN (papel fora de LEGACY_EDIT_OWN_ROLES): lead de outro = 403.
    const ownOnlyKeyId = await keyWith(OWNONLY_KEY, { ...presetPermissions("readOnly", { role: "admin" }), leads: "edit_own", inbox: "reply" });
    const otherMember = await ctx.db.insert("teamMembers", {
      organizationId: a.organizationId, name: "Vendedora", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const othersLeadId = await ctx.db.insert("leads", {
      organizationId: a.organizationId, title: "Lead da Vendedora", contactId: a.contactId, boardId: a.boardId, stageId: a.stageId,
      value: 100, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now, assignedTo: otherMember,
    });
    const taskId = await ctx.db.insert("tasks", {
      organizationId: a.organizationId, title: "Ligar", type: "task", status: "pending", priority: "medium",
      createdBy: a.adminId, createdAt: now, updatedAt: now,
    } as any);
    return { a, b, otherMember, othersLeadId, taskId, ownOnlyKeyId };
  });
  const get = (path: string, key = KEY) => t.fetch(path, { method: "GET", headers: { "X-API-Key": key } });
  const send = (method: string, path: string, body: unknown, key = KEY) =>
    t.fetch(path, { method, headers: { "X-API-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const post = (path: string, body: unknown, key = KEY) => send("POST", path, body, key);
  return { t, ids, get, post, send };
}

describe("1. cursor inválido = 400 invalid_cursor em toda lista", () => {
  test("formato por tipo de lista (pura)", () => {
    expect(isValidRestCursor(undefined, "creation")).toBe(true);
    expect(isValidRestCursor("", "creation")).toBe(true);
    expect(isValidRestCursor("1765465200000.001|10001;leads", "creation")).toBe(true);
    expect(isValidRestCursor("1765465200000|jd7abc123def456", "creation")).toBe(true);
    for (const bad of ["abc", "abc|def", "123", "1|", "|abc", "-1|abc", "1|a b", "1|a|b", "YWJj", "x".repeat(5000)]) {
      expect(isValidRestCursor(bad, "creation"), bad).toBe(false);
    }
    expect(isValidRestCursor(encodeSyncCursor({ u: 1, t: 2, i: ["x"] }), "sync")).toBe(true);
    expect(isValidRestCursor("1765465200000|abc", "sync")).toBe(false);
    expect(isValidRestCursor("lm|1|2|abc", "queue")).toBe(true);
    expect(isValidRestCursor("1|abc", "queue")).toBe(false);
    expect(isValidRestCursor("1|2|abc", "due")).toBe(true);
    expect(isValidRestCursor("abc", "due")).toBe(false);
    expect(isValidRestCursor("1|2.5", "numberPair")).toBe(true);
    expect(isValidRestCursor("1|abc", "numberPair")).toBe(false);
    expect(isValidRestCursor("opaque-convex-cursor", "opaque")).toBe(true);
    expect(isValidRestCursor("com espaço", "opaque")).toBe(false);
  });

  test("erro de cursor do Convex só vira 400 quando a requisição trouxe cursor", () => {
    const convexCursorError = new Error("Uncaught Error: Invalid cursor: expected ...");
    expect(isRestCursorError(convexCursorError, true)).toBe(true);
    expect(isRestCursorError(new Error("cursor inválido para updatedSince: use o nextCursor"), true)).toBe(true);
    expect(isRestCursorError(convexCursorError, false)).toBe(false);
    expect(isRestCursorError(new Error("Too many bytes read in a single function execution"), true)).toBe(false);
  });

  test("as listas que davam 200 vazio respondem 400 invalid_cursor (e o MESMO corpo nas que já davam 400)", async () => {
    const { ids, get } = await seed();
    const routes = [
      "/api/v1/leads",
      "/api/v1/contacts",
      "/api/v1/conversations",
      "/api/v1/conversations?unread=true",
      "/api/v1/tasks",
      "/api/v1/handoffs",
      `/api/v1/activities?leadId=${ids.a.leadId}`,
      "/api/v1/audit-logs",
      "/api/v1/tasks/overdue",
      `/api/v1/tasks/comments?taskId=${ids.taskId}`,
      `/api/v1/calendar/events?startDate=${NOW - 86_400_000}&endDate=${NOW}`,
      "/api/v1/scheduling/appointments?from=2026-12-14",
      `/api/v1/conversations/messages?conversationId=${ids.a.conversationId}&cursor=com%20espa%C3%A7o`,
    ];
    for (const route of routes) {
      for (const cursor of ["abc", "abc|def", "123", "YWJjZGVm"]) {
        const url = route.includes("cursor=") ? route : `${route}${route.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
        const res = await get(url);
        expect(res.status, url).toBe(400);
        const body = await res.json();
        expect(body.code, url).toBe(INVALID_CURSOR_CODE);
        expect(body.error, url).toMatch(/^Invalid cursor/);
        if (route.includes("cursor=")) break;
      }
    }
  });

  test("com updatedSince/since o cursor é o de sincronização: o de lista comum é 400", async () => {
    const { get } = await seed();
    for (const route of ["/api/v1/leads?updatedSince=2026-12-01", "/api/v1/contacts?updatedSince=2026-12-01", "/api/v1/tasks?updatedSince=2026-12-01", "/api/v1/conversations?updatedSince=2026-12-01", "/api/v1/handoffs?since=2026-12-01"]) {
      const res = await get(`${route}&cursor=${encodeURIComponent("1765465200000|abc")}`);
      expect(res.status, route).toBe(400);
      expect((await res.json()).code, route).toBe(INVALID_CURSOR_CODE);
    }
  });

  test("o nextCursor de verdade continua valendo (página 2 dos leads)", async () => {
    const { get } = await seed();
    const first = await (await get("/api/v1/leads?limit=2")).json();
    expect(first.leads).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    const second = await get(`/api/v1/leads?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(second.status).toBe(200);
    const body = await second.json();
    expect(body.leads.length).toBeGreaterThan(0);
    const seen = new Set(first.leads.map((l: { _id: string }) => l._id));
    for (const lead of body.leads) expect(seen.has(lead._id)).toBe(false);
  });
});

async function storeFile(
  t: Awaited<ReturnType<typeof seed>>["t"],
  organizationId: Id<"organizations">,
  fields: Record<string, unknown>
): Promise<{ fileId: Id<"files">; storageId: string }> {
  return await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["conteudo"], { type: "application/pdf" }));
    const fileId = await ctx.db.insert("files", {
      organizationId, storageId, name: "doc.pdf", mimeType: "application/pdf", size: 8, createdAt: Date.now(),
      fileType: "lead_document", ...fields,
    } as any);
    return { fileId, storageId };
  });
}

describe("2. POST /api/v1/files/delete (forma plana)", () => {
  test("apaga o arquivo e o blob, solta o vínculo do lead, audita com a chave; apagar de novo = 404", async () => {
    const { t, ids, post } = await seed();
    const { fileId, storageId } = await storeFile(t, ids.a.organizationId, { leadId: ids.a.leadId, uploadedBy: ids.a.adminId });
    await t.run((ctx) =>
      ctx.db.insert("leadDocuments", { organizationId: ids.a.organizationId, leadId: ids.a.leadId, fileId, uploadedBy: ids.a.adminId, createdAt: NOW })
    );
    const res = await post("/api/v1/files/delete", { fileId });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, fileId, deleted: true });
    const after = await t.run(async (ctx) => ({
      file: await ctx.db.get(fileId),
      blob: await ctx.storage.get(storageId as Id<"_storage">),
      docs: await ctx.db.query("leadDocuments").withIndex("by_lead", (q) => q.eq("leadId", ids.a.leadId)).collect(),
      audit: (await ctx.db.query("auditLogs").collect()).find((l) => l.entityType === "file" && l.action === "delete"),
    }));
    expect(after.file).toBeNull();
    expect(after.blob).toBeNull();
    expect(after.docs).toEqual([]);
    expect(after.audit?.metadata).toMatchObject({ via: "api", apiKeyId: ids.a.apiKeyId });

    const again = await post("/api/v1/files/delete", { fileId });
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ error: "File not found", code: 404 });
  });

  test("anexo já usado numa mensagem = 409 file_in_message; nada apagado", async () => {
    const { t, ids, post } = await seed();
    const messageId = await t.run((ctx) =>
      ctx.db.insert("messages", {
        organizationId: ids.a.organizationId, conversationId: ids.a.conversationId, leadId: ids.a.leadId, direction: "outbound",
        senderType: "human", content: "segue", contentType: "file", isInternal: false, createdAt: NOW,
      } as any)
    );
    const { fileId } = await storeFile(t, ids.a.organizationId, { fileType: "message_attachment", messageId, uploadedBy: ids.a.adminId });
    const res = await post("/api/v1/files/delete", { fileId });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: FILE_IN_SENT_MESSAGE, code: "file_in_message" });
    expect(await t.run((ctx) => ctx.db.get(fileId))).not.toBeNull();
  });

  test("anexo ainda não enviado sai; sem inbox:view_own = 404", async () => {
    const { t, ids, post } = await seed();
    const draft = await storeFile(t, ids.a.organizationId, { fileType: "message_attachment", uploadedBy: ids.a.adminId });
    expect((await post("/api/v1/files/delete", { fileId: draft.fileId }, NOINBOX_KEY)).status).toBe(404);
    expect((await post("/api/v1/files/delete", { fileId: draft.fileId })).status).toBe(200);
  });

  test("outra org, tipo que a API não sobe e sem fileId: 404/404/400", async () => {
    const { t, ids, post } = await seed();
    const foreign = await storeFile(t, ids.b.organizationId, { fileType: "contact_photo", contactId: ids.b.contactId });
    expect((await post("/api/v1/files/delete", { fileId: foreign.fileId })).status).toBe(404);
    const importFile = await storeFile(t, ids.a.organizationId, { fileType: "import_file", uploadedBy: ids.a.adminId });
    expect((await post("/api/v1/files/delete", { fileId: importFile.fileId })).status).toBe(404);
    expect(await t.run((ctx) => ctx.db.get(foreign.fileId))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(importFile.fileId))).not.toBeNull();
    expect((await post("/api/v1/files/delete", {})).status).toBe(400);
  });

  test("documento do lead de outro membro com só edit_own (papel fora do legado) = 403; o próprio sai", async () => {
    const { t, ids, post } = await seed();
    const others = await storeFile(t, ids.a.organizationId, { leadId: ids.othersLeadId, uploadedBy: ids.otherMember });
    const res = await post("/api/v1/files/delete", { fileId: others.fileId }, OWNONLY_KEY);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/seus próprios registros/);
    // Lead sem responsável = "próprio" (fila).
    const mine = await storeFile(t, ids.a.organizationId, { leadId: ids.a.leadId, uploadedBy: ids.a.adminId });
    expect((await post("/api/v1/files/delete", { fileId: mine.fileId }, OWNONLY_KEY)).status).toBe(200);
  });

  test("as rotas com :id não existem mais", async () => {
    const { t, ids } = await seed();
    const { fileId } = await storeFile(t, ids.a.organizationId, { leadId: ids.a.leadId });
    const res = await t.fetch(`/api/v1/files/${fileId}`, { method: "DELETE", headers: { "X-API-Key": KEY } });
    expect(res.status).toBe(404);
    expect(await t.run((ctx) => ctx.db.get(fileId))).not.toBeNull();
  });
});

describe("3. chave somente leitura não grava", () => {
  test("PUT /notifications/preferences = 403; GET segue 200; nada gravado", async () => {
    const { t, get, send } = await seed();
    const res = await send("PUT", "/api/v1/notifications/preferences", { newMessage: false }, READONLY_KEY);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: READ_ONLY_KEY_DENIED_MESSAGE, code: 403 });
    expect((await get("/api/v1/notifications/preferences", READONLY_KEY)).status).toBe(200);
    expect(await t.run((ctx) => ctx.db.query("notificationPreferences").collect())).toEqual([]);
    // Outras escritas com a mesma chave também.
    expect((await send("POST", "/api/v1/conversations/read", { conversationId: "x" }, READONLY_KEY)).status).toBe(403);
  });
});

describe("4. send-template com conversa de outra org = 404 padrão", () => {
  test("mesma forma de /conversations/send", async () => {
    const { ids, post } = await seed();
    const res = await post("/api/v1/conversations/send-template", {
      conversationId: ids.b.conversationId, templateName: "boas_vindas", languageCode: "pt_BR",
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Conversa não encontrada", code: 404 });
  });
});

describe("7. id malformado diz o campo", () => {
  test("evento, agendamento e fechamento", async () => {
    const { get } = await seed();
    for (const [url, field, table] of [
      ["/api/v1/calendar/events/get?id=lixo", "id", "calendarEvents"],
      ["/api/v1/scheduling/appointments/get?id=lixo", "id", "schedAppointments"],
      ["/api/v1/scheduling/closures/get?runId=lixo", "runId", "schedClosureRuns"],
    ] as const) {
      const res = await get(url);
      expect(res.status, url).toBe(400);
      const body = await res.json();
      expect(body.error, url).toBe(`Invalid value for ${field}: expected v.id("${table}")`);
      expect(body.error, url).not.toContain("lixo");
    }
  });
});
