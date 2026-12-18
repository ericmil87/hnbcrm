/// <reference types="vite/client" />
/**
 * Frente N da rodada de integração (REST): jornadas do agente de atendimento e do SDR.
 * P1-1 `leads/create` (nada sai para o cliente) · P1-5 ações do inbox · P1-6 fila · P1-7 procurar antes de criar ·
 * P1-8 `Idempotency-Key` nas criações · P1-9 pedido de aprovação · achados do E2E (D15, N4, N5, N9, N10, N12).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { ROUTE_PERMISSIONS } from "./router";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_front_n_0001";
const OTHER_KEY = "hnb_test_front_n_0002";
const AI_KEY = "hnb_test_front_n_0003";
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
      const adminUser = await ctx.db.insert("users", {});
      const adminId = await ctx.db.insert("teamMembers", {
        organizationId, userId: adminUser, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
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
      const contactId = await ctx.db.insert("contacts", {
        organizationId, firstName: "Cliente", phone: "5511988887777", whatsappNumber: "5511988887777", email: "cliente@example.test",
        tags: [], createdAt: now, updatedAt: now,
      });
      const leadId = await ctx.db.insert("leads", {
        organizationId, title: "Lead", contactId, boardId, stageId, value: 100, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        qualification: { budget: true, authority: false, need: true, timeline: false, score: 50 },
        lastActivityAt: now, createdAt: now, updatedAt: now,
      } as any);
      const conversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "webchat", status: "active", lastMessageAt: now - 1000,
        unreadCount: 3, hasUnread: true, messageCount: 0, createdAt: now, updatedAt: now,
      } as any);
      const quietConversationId = await ctx.db.insert("conversations", {
        organizationId, leadId, channel: "webchat", status: "active", lastMessageAt: now - 5000,
        unreadCount: 0, assignedTo: adminId, messageCount: 0, createdAt: now, updatedAt: now,
      } as any);
      return { organizationId, adminId, boardId, stageId, contactId, leadId, conversationId, quietConversationId };
    };
    const a = await mkOrg("org-a", KEY);
    const b = await mkOrg("org-b", OTHER_KEY);
    const sellerUser = await ctx.db.insert("users", {});
    const sellerId = await ctx.db.insert("teamMembers", {
      organizationId: a.organizationId, userId: sellerUser, name: "Vendedora", role: "agent", type: "human", status: "active",
      createdAt: now, updatedAt: now,
    });
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId: a.organizationId, name: "Agente", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("apiKeys", {
      organizationId: a.organizationId, teamMemberId: aiId, name: "ia", keyHash: await sha256Hex(AI_KEY), isActive: true, createdAt: now,
    });
    return { a, b, sellerId, aiId };
  });
  const get = (path: string, key = KEY) => t.fetch(path, { method: "GET", headers: { "X-API-Key": key } });
  const post = (path: string, body: unknown, key = KEY, headers: Record<string, string> = {}) =>
    t.fetch(path, {
      method: "POST",
      headers: { "X-API-Key": key, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  return { t, ids, get, post };
}

describe("rotas novas têm nível no ROUTE_PERMISSIONS", () => {
  test("cada rota nova tem o nível de escrita certo", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/leads/create"]).toEqual({ category: "leads", level: "edit_own" });
    expect(ROUTE_PERMISSIONS["GET /api/v1/contacts/lookup"]).toEqual({ category: "contacts", level: "view" });
    expect(ROUTE_PERMISSIONS["POST /api/v1/conversations/read"]).toEqual({ category: "inbox", level: "view_own" });
    expect(ROUTE_PERMISSIONS["POST /api/v1/conversations/archive"]).toEqual({ category: "inbox", level: "reply" });
    expect(ROUTE_PERMISSIONS["POST /api/v1/conversations/assume"]).toEqual({ category: "inbox", level: "reply" });
    expect(ROUTE_PERMISSIONS["GET /api/v1/conversations/ai-state"]).toEqual({ category: "inbox", level: "view_own" });
    expect(ROUTE_PERMISSIONS["POST /api/v1/conversations/ai-pause"]).toEqual({ category: "inbox", level: "reply" });
    expect(ROUTE_PERMISSIONS["GET /api/v1/files/url"]).toEqual({ category: "leads", level: "view_own" });
    expect(ROUTE_PERMISSIONS["POST /api/v1/approvals/request"]).toEqual({ category: "inbox", level: "reply" });
  });
});

describe("P1-1: POST /leads/create não envia nada ao cliente", () => {
  test("cria lead + nota interna, reaproveita o contato pelo telefone em outra grafia, sem conversa nem mensagem", async () => {
    const { t, ids, post } = await seed();
    const res = await post("/api/v1/leads/create", {
      title: "Indicação do João",
      contact: { firstName: "Cli", phone: "+55 (11) 98888-7777" },
      tags: ["consent-whatsapp"],
      note: "Pediu orçamento por telefone",
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.contactId).toBe(ids.a.contactId);
    expect(body.contactCreated).toBe(false);
    expect(body.boardId).toBe(ids.a.boardId);
    const after = await t.run(async (ctx) => {
      const lead = await ctx.db.get(body.leadId as Id<"leads">);
      const convs = await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", body.leadId as Id<"leads">)).collect();
      const acts = await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", body.leadId as Id<"leads">)).collect();
      const msgs = await ctx.db.query("messages").collect();
      return { lead, convs, acts, msgs };
    });
    expect(after.lead?.assignedTo).toBeUndefined();
    expect(after.convs).toHaveLength(0);
    expect(after.msgs).toHaveLength(0);
    const note = after.acts.find((a) => a.type === "note");
    expect(note?.content).toBe("Pediu orçamento por telefone");
    expect(note?._id).toBe(body.noteActivityId);
  });

  test("contactId de outra org = 404 sem criar o lead; funil de outra org = 404", async () => {
    const { t, ids, post } = await seed();
    const res = await post("/api/v1/leads/create", { title: "X", contactId: ids.b.contactId });
    expect(res.status).toBe(404);
    const res2 = await post("/api/v1/leads/create", { title: "X", boardId: ids.b.boardId });
    expect(res2.status).toBe(404);
    const count = await t.run(async (ctx) =>
      (await ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect()).length
    );
    expect(count).toBe(1);
  });
});

describe("leads/create com contact: criar/completar contato exige contacts:edit", () => {
  async function seedNoPhone(t: Awaited<ReturnType<typeof seed>>["t"], organizationId: Id<"organizations">) {
    return await t.run(async (ctx) => {
      await ctx.db.insert("webhooks", {
        organizationId, name: "Tudo", url: "https://example.test/hook", events: ["*"], secret: "segredo", isActive: true, createdAt: NOW,
      });
      return await ctx.db.insert("contacts", {
        organizationId, firstName: "Sem", email: "sem@fone.test", tags: [], createdAt: NOW, updatedAt: NOW,
      });
    });
  }
  async function restrictKey(t: Awaited<ReturnType<typeof seed>>["t"]) {
    await t.run(async (ctx) => {
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.name === "k")!;
      await ctx.db.patch(key._id, {
        permissions: {
          leads: "edit_all", contacts: "view", inbox: "none", tasks: "none", reports: "none",
          team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "none",
        },
      } as any);
    });
  }
  const contactEvents = async (t: Awaited<ReturnType<typeof seed>>["t"]) =>
    (await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect()))
      .filter((j) => j.name.includes("internalEnqueueEvent"))
      .map((j) => j.args[0] as { event: string; payload: any })
      .filter((a) => a.event === "contact.updated");

  test("sem contacts:edit: reaproveita o contato existente SEM completar o telefone", async () => {
    const { t, ids, post } = await seed();
    const contactId = await seedNoPhone(t, ids.a.organizationId);
    await restrictKey(t);
    const res = await post("/api/v1/leads/create", { title: "X", contact: { email: "sem@fone.test", phone: "11 97777-1234" } });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ contactId, contactCreated: false });
    const c = await t.run(async (ctx) => ctx.db.get(contactId));
    expect(c?.phone).toBeUndefined();
    expect(c?.whatsappNumber).toBeUndefined();
    expect(await contactEvents(t)).toEqual([]);
  });

  test("sem contacts:edit e sem contato achado: 403 contact_edit_required, nada criado", async () => {
    const { t, ids, post } = await seed();
    await restrictKey(t);
    const res = await post("/api/v1/leads/create", { title: "Novo", contact: { email: "novo@x.test", firstName: "Novo" } });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("contact_edit_required");
    expect(body.error).toMatch(/contacts: edit/);
    const counts = await t.run(async (ctx) => ({
      leads: (await ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect()).length,
      contacts: (await ctx.db.query("contacts").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect()).length,
    }));
    expect(counts).toEqual({ leads: 1, contacts: 1 });
  });

  test("com contacts:edit: completar o telefone audita, emite contact.updated com changedFields e atualiza searchText", async () => {
    const { t, ids, post } = await seed();
    const contactId = await seedNoPhone(t, ids.a.organizationId);
    const res = await post("/api/v1/leads/create", { title: "X", contact: { email: "sem@fone.test", phone: "11 97777-1234" } });
    expect(res.status).toBe(201);
    const c = await t.run(async (ctx) => ctx.db.get(contactId));
    expect(c?.phone).toBeTruthy();
    expect(c?.whatsappNumber).toBe("5511977771234");
    expect(c?.searchText).toContain(c!.phone!);
    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect())
        .find((r) => r.entityId === contactId && r.action === "update")
    );
    expect(audit?.actorId).toBe(ids.a.adminId);
    const ev = await contactEvents(t);
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ contactId, changedFields: ["phone", "whatsappNumber"], source: "api" });
  });
});

describe("P1-8: Idempotency-Key nas criações", () => {
  test("repetir leads/create com a mesma chave devolve o mesmo lead (replayed); corpo diferente = 409", async () => {
    const { t, ids, post } = await seed();
    const h = { "Idempotency-Key": "lead-abc-1" };
    const first = await post("/api/v1/leads/create", { title: "Uma vez", contactId: ids.a.contactId }, KEY, h);
    expect(first.status).toBe(201);
    const a = await first.json();
    const again = await post("/api/v1/leads/create", { title: "Uma vez", contactId: ids.a.contactId }, KEY, h);
    expect(again.status).toBe(201);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    const b = await again.json();
    expect(b.leadId).toBe(a.leadId);
    expect(b.replayed).toBe(true);
    const other = await post("/api/v1/leads/create", { title: "Outro", contactId: ids.a.contactId }, KEY, h);
    expect(other.status).toBe(409);
    expect((await other.json()).code).toBe("idempotency_key_reused");
    const count = await t.run(async (ctx) =>
      (await ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect()).length
    );
    expect(count).toBe(2);
  });

  test("tasks/create e activities com a mesma chave não duplicam; erro libera a chave", async () => {
    const { t, ids, post } = await seed();
    const h = { "Idempotency-Key": "task-1" };
    const r1 = await post("/api/v1/tasks/create", { title: "Ligar" }, KEY, h);
    const r2 = await post("/api/v1/tasks/create", { title: "Ligar" }, KEY, h);
    expect(r1.status).toBe(201);
    expect((await r2.json()).taskId).toBe((await r1.json()).taskId);
    const tasks = await t.run(async (ctx) => ctx.db.query("tasks").collect());
    expect(tasks).toHaveLength(1);

    const bad = await post("/api/v1/activities", { leadId: ids.b.leadId, type: "note", content: "x" }, KEY, { "Idempotency-Key": "act-1" });
    expect(bad.status).toBe(404);
    const good = await post("/api/v1/activities", { leadId: ids.a.leadId, type: "note", content: "x" }, KEY, { "Idempotency-Key": "act-1" });
    expect(good.status).toBe(201);
  });

  test("chave fora do formato = 400", async () => {
    const { post } = await seed();
    const res = await post("/api/v1/tasks/create", { title: "x" }, KEY, { "Idempotency-Key": "com espaço" });
    expect(res.status).toBe(400);
  });
});

describe("P1-7: procurar antes de criar", () => {
  test("contacts/lookup acha pelo telefone em outra grafia e pelo e-mail; outra org não aparece", async () => {
    const { ids, get } = await seed();
    const byPhone = await (await get("/api/v1/contacts/lookup?phone=" + encodeURIComponent("(11) 98888-7777"))).json();
    expect(byPhone.found).toBe(true);
    expect(byPhone.contacts.map((c: any) => c._id)).toEqual([ids.a.contactId]);
    const byEmail = await (await get("/api/v1/contacts/lookup?email=CLIENTE@example.test")).json();
    expect(byEmail.contacts[0]._id).toBe(ids.a.contactId);
    const none = await (await get("/api/v1/contacts/lookup?phone=5521911112222")).json();
    expect(none).toMatchObject({ found: false, contacts: [] });
    expect((await get("/api/v1/contacts/lookup")).status).toBe(400);
  });

  test("contacts/create com telefone existente = 409 duplicate + contactId; allowDuplicate cria; telefone normalizado", async () => {
    const { t, ids, post } = await seed();
    const dup = await post("/api/v1/contacts/create", { firstName: "Outro", phone: "+55 11 98888-7777" });
    expect(dup.status).toBe(409);
    const body = await dup.json();
    expect(body).toMatchObject({ code: "duplicate", contactId: ids.a.contactId });
    const forced = await post("/api/v1/contacts/create", { firstName: "Outro", phone: "+55 11 98888-7777", allowDuplicate: true });
    expect(forced.status).toBe(201);
    const fresh = await post("/api/v1/contacts/create", { firstName: "Novo", phone: "+55 (21) 97777-6666" });
    expect(fresh.status).toBe(201);
    const { contactId } = await fresh.json();
    const stored = await t.run(async (ctx) => ctx.db.get(contactId));
    expect((stored as any).phone).toMatch(/^55219/);
  });

  test("GET /leads?contactId= devolve só os leads do contato", async () => {
    const { ids, get } = await seed();
    const res = await get(`/api/v1/leads?contactId=${ids.a.contactId}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.leads.map((l: any) => l._id)).toEqual([ids.a.leadId]);
    const other = await (await get(`/api/v1/leads?contactId=${ids.b.contactId}`)).json();
    expect(other.leads ?? []).toHaveLength(0);
  });
});

describe("P1-6: fila de conversas", () => {
  test("unread=true, assignedTo=me|unassigned, view=compact; sem filtros a resposta é a de sempre", async () => {
    const { ids, get } = await seed();
    const unread = await (await get("/api/v1/conversations?unread=true&view=compact")).json();
    expect(unread.conversations.map((c: any) => c._id)).toEqual([ids.a.conversationId]);
    const row = unread.conversations[0];
    expect(row.unreadCount).toBe(3);
    expect(row).not.toHaveProperty("lead");
    const mine = await (await get("/api/v1/conversations?assignedTo=me")).json();
    expect(mine.conversations.map((c: any) => c._id)).toEqual([ids.a.quietConversationId]);
    const unassigned = await (await get("/api/v1/conversations?assignedTo=unassigned&order=lastMessage")).json();
    expect(unassigned.conversations.map((c: any) => c._id)).toEqual([ids.a.conversationId]);
    const legacy = await (await get("/api/v1/conversations")).json();
    expect(legacy.conversations).toHaveLength(2);
    expect((await get("/api/v1/conversations?unread=yes")).status).toBe(400);
    expect((await get("/api/v1/conversations?view=tiny")).status).toBe(400);
  });
});

describe("P1-5: ações do inbox", () => {
  test("ler, arquivar, pausar a IA, estado da IA e assumir (humano)", async () => {
    const { t, ids, get, post } = await seed();
    const c = ids.a.conversationId;
    expect((await (await post("/api/v1/conversations/read", { conversationId: c })).json()).success).toBe(true);
    const pause = await (await post("/api/v1/conversations/ai-pause", { conversationId: c })).json();
    expect(pause).toMatchObject({ success: true, paused: true, changed: true });
    const state = await (await get(`/api/v1/conversations/ai-state?conversationId=${c}`)).json();
    expect(state).toMatchObject({ conversationId: c, paused: true });
    const assumed = await (await post("/api/v1/conversations/assume", { conversationId: c })).json();
    expect(assumed).toMatchObject({ success: true, mode: "assumed" });
    const archived = await (await post("/api/v1/conversations/archive", { conversationId: c })).json();
    expect(archived).toMatchObject({ success: true, archived: true, changed: true });
    const doc = await t.run(async (ctx) => ctx.db.get(c));
    expect((doc as any).unreadCount ?? 0).toBe(0);
    expect((doc as any).archivedAt).toBeDefined();
    const audits = await t.run(async (ctx) =>
      ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "conversation").eq("entityId", c)).collect()
    );
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });

  test("conversa de outra org = 404 em todas; agente de IA sem setores recebe 400 com o caminho", async () => {
    const { ids, get, post } = await seed();
    const foreign = ids.b.conversationId;
    for (const path of ["/api/v1/conversations/read", "/api/v1/conversations/archive", "/api/v1/conversations/assume", "/api/v1/conversations/ai-pause"]) {
      const res = await post(path, { conversationId: foreign });
      expect(res.status, path).toBe(404);
    }
    expect((await get(`/api/v1/conversations/ai-state?conversationId=${foreign}`)).status).toBe(404);
    const ai = await post("/api/v1/conversations/assume", { conversationId: ids.a.conversationId }, AI_KEY);
    expect(ai.status).toBe(400);
    expect((await ai.json()).error).toContain("ai-pause");
  });
});

describe("P1-9: pedido de aprovação humana", () => {
  test("avisa quem pode decidir, com link; repetir na mesma hora = 429; registra auditoria", async () => {
    const { t, ids, post } = await seed();
    const body = { kind: "custom", entityId: ids.a.leadId, note: "Cliente pediu desconto de 20%" };
    const res = await post("/api/v1/approvals/request", body, AI_KEY);
    expect(res.status).toBe(201);
    const out = await res.json();
    expect(out).toMatchObject({ success: true, entityType: "leads", path: `/app/pipeline?lead=${ids.a.leadId}` });
    expect(out.notified).toBeGreaterThanOrEqual(1);
    const notes = await t.run(async (ctx) => ctx.db.query("notifications").collect());
    const forSeller = notes.find((n) => n.memberId === ids.sellerId);
    expect(forSeller?.type).toBe("approval_requested");
    expect((forSeller?.data as any)?.path).toBe(`/app/pipeline?lead=${ids.a.leadId}`);
    const again = await post("/api/v1/approvals/request", body, AI_KEY);
    expect(again.status).toBe(429);
    expect((await again.json()).code).toBe("approval_throttled");
    const audit = await t.run(async (ctx) =>
      ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "approval_request")).collect()
    );
    expect(audit).toHaveLength(1);
  });

  test("tipo inválido = 400; campaign_launch sem entityId = 400; entidade de outra org = 404", async () => {
    const { ids, post } = await seed();
    expect((await post("/api/v1/approvals/request", { kind: "x", note: "n" })).status).toBe(400);
    expect((await post("/api/v1/approvals/request", { kind: "campaign_launch", note: "n" })).status).toBe(400);
    expect((await post("/api/v1/approvals/request", { kind: "custom", entityId: ids.b.leadId, note: "n" })).status).toBe(404);
  });

  test("campanha: quem não tem campaigns:view recebe 404 (não confirma que existe); com a permissão, 201", async () => {
    const { t, ids, post } = await seed();
    const campaignId = await t.run(async (ctx) => {
      const configId = await ctx.db.insert("channelConfigs", {
        organizationId: ids.a.organizationId, channel: "whatsapp", provider: "meta", displayName: "Oficial", status: "active",
        createdAt: NOW, updatedAt: NOW,
      } as any);
      return await ctx.db.insert("campaigns", {
        organizationId: ids.a.organizationId, name: "Black Friday", status: "draft", channelConfigId: configId, provider: "meta",
        content: { kind: "text", variants: [{ text: "Oi" }] }, audience: { source: "manual" },
        schedule: { timezone: "UTC", windowStartHour: 0, windowEndHour: 24, days: [0, 1, 2, 3, 4, 5, 6] },
        pacing: { minDelaySec: 1, maxDelaySec: 2, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 1000 },
        safeMode: true, safety: { checkNumbersFirst: false },
        stats: { total: 0, pending: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
        createdBy: ids.a.adminId, createdAt: NOW, updatedAt: NOW,
      } as never);
    });
    const aiKey = await t.run(async (ctx) => (await ctx.db.query("apiKeys").collect()).find((k) => k.name === "ia")!._id);
    await t.run((ctx) =>
      ctx.db.patch(aiKey, {
        permissions: {
          leads: "view_all", contacts: "view", inbox: "reply", tasks: "none", reports: "none",
          team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "none",
        },
      } as any)
    );
    const hidden = await post("/api/v1/approvals/request", { kind: "campaign_launch", entityId: campaignId, note: "lançar" }, AI_KEY);
    expect(hidden.status).toBe(404);
    expect(JSON.stringify(await hidden.json())).not.toContain("Black Friday");
    await t.run((ctx) => ctx.db.patch(aiKey, { permissions: undefined } as any));
    const ok = await post("/api/v1/approvals/request", { kind: "campaign_launch", entityId: campaignId, note: "lançar" }, AI_KEY);
    expect(ok.status).toBe(201);
  });
});

describe("achados do E2E", () => {
  test("D15: preferências devolvem os flags da agenda", async () => {
    const { get } = await seed();
    const prefs = await (await get("/api/v1/notifications/preferences")).json();
    const flat = prefs.preferences ?? prefs;
    for (const k of ["agendaConflict", "agendaAiBooked", "agendaChanged"]) expect(flat, k).toHaveProperty(k);
  });

  test("N4: corpo que não é JSON = 400 em qualquer rota", async () => {
    const { t } = await seed();
    for (const path of ["/api/v1/tasks/create", "/api/v1/leads/update", "/api/v1/conversations/send"]) {
      const res = await t.fetch(path, { method: "POST", headers: { "X-API-Key": KEY, "Content-Type": "application/json" }, body: "{oops" });
      expect(res.status, path).toBe(400);
      expect((await res.json()).error).toBe("Invalid JSON body");
    }
  });

  test("N5: nota em conversa de outra org = 404 sem confirmar o id", async () => {
    const { ids, post } = await seed();
    const res = await post("/api/v1/conversations/send", { conversationId: ids.b.conversationId, content: "x", isInternal: true });
    expect(res.status).toBe(404);
    // O texto é o do envio (frente J); o que importa é o 404 sem dizer que o id existe em outra org.
    expect((await res.json()).error).toMatch(/not found|não encontrada/i);
  });

  test("N9: qualification null limpa o BANT", async () => {
    const { t, ids, post } = await seed();
    const res = await post("/api/v1/leads/update", { leadId: ids.a.leadId, qualification: null });
    expect(res.status).toBe(200);
    const lead = await t.run(async (ctx) => ctx.db.get(ids.a.leadId));
    expect((lead as any).qualification).toBeUndefined();
  });

  test("N12: limit inválido = 400; ausente segue o padrão", async () => {
    const { get } = await seed();
    for (const q of ["abc", "0", "-3"]) {
      const res = await get(`/api/v1/leads?limit=${q}`);
      expect(res.status, q).toBe(400);
      expect((await res.json()).error).toMatch(/limit/);
    }
    expect((await get("/api/v1/leads")).status).toBe(200);
    expect((await get("/api/v1/leads?limit=9999")).status).toBe(200);
  });

  test("N10: sala não acompanhada responde monitored:false com aviso", async () => {
    const { t, ids, get } = await seed();
    const groupChatId = await t.run(async (ctx) => {
      const now = Date.now();
      const configId = await ctx.db.insert("channelConfigs", {
        organizationId: ids.a.organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge",
        status: "active", createdAt: now, updatedAt: now,
      } as any);
      return await ctx.db.insert("groupChats", {
        organizationId: ids.a.organizationId, channelConfigId: configId, jid: "1203@g.us", subject: "Sala", monitored: false,
        createdAt: now, updatedAt: now,
      } as any);
    });
    const res = await get(`/api/v1/groups/messages?groupChatId=${groupChatId}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ messages: [], monitored: false });
    expect(body.warning).toMatch(/not monitored/);
  });

  test("inbound/lead aceita Idempotency-Key (não duplica o lead)", async () => {
    const { t, ids, post } = await seed();
    const h = { "Idempotency-Key": "inb-1" };
    const body = { title: "Site", contact: { email: "novo@example.test" } };
    const r1 = await post("/api/v1/inbound/lead", body, KEY, h);
    const r2 = await post("/api/v1/inbound/lead", body, KEY, h);
    expect(r1.status).toBe(201);
    expect((await r2.json()).leadId).toBe((await r1.json()).leadId);
    const count = await t.run(async (ctx) =>
      (await ctx.db.query("leads").withIndex("by_organization", (q) => q.eq("organizationId", ids.a.organizationId)).collect()).length
    );
    expect(count).toBe(2);
  });

  test("files/url: arquivo da org devolve a URL; de outra org = 404", async () => {
    const { t, ids, get } = await seed();
    const [mine, theirs] = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["oi"]));
      const mk = (organizationId: any) =>
        ctx.db.insert("files", { organizationId, storageId, name: "a.txt", mimeType: "text/plain", size: 2, fileType: "message_attachment", createdAt: Date.now() });
      return [await mk(ids.a.organizationId), await mk(ids.b.organizationId)];
    });
    const ok = await get(`/api/v1/files/url?fileId=${mine}`);
    expect(ok.status).toBe(200);
    expect(typeof (await ok.json()).url).toBe("string");
    expect((await get(`/api/v1/files/url?fileId=${theirs}`)).status).toBe(404);
    expect((await get("/api/v1/files/url")).status).toBe(400);
  });
});
