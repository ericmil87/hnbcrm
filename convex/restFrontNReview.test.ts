/// <reference types="vite/client" />
/**
 * Frente N, revisão adversarial do PR #292: agente não tira conversa de pessoa (`ai-pause`, `assume`), pedido de
 * aprovação (nível, teto do ator, note só no sino, carteira), `leads/create` com uma busca só (`ambiguous_contact`),
 * fila do restrito com cursor nas fontes, `files/url` só de atendimento, `POST /files` com tamanho/tipo reais.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import schema from "./schema";
import type { Id } from "./_generated/dataModel";
import { ROUTE_PERMISSIONS } from "./router";
import { buildPushPayload } from "./lib/webPush";
import { buildNotificationCard } from "./lib/telegramNotifications";
import { stripUrls } from "./lib/approvalRequests";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_front_n_rev_01"; // admin (pessoa)
const AI_KEY = "hnb_test_front_n_rev_02"; // membro IA
const SELLER_KEY = "hnb_test_front_n_rev_03"; // vendedora (pessoa, chave normal)
const SELLER_AGENT_KEY = "hnb_test_front_n_rev_04"; // vendedora, chave criada para agir como agente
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

async function seed(opts: { modules?: Record<string, boolean> } = {}) {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "org", slug: "org-rev",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.modules ? { modules: opts.modules } : {}) } as any,
      createdAt: now, updatedAt: now,
    });
    const otherOrgId = await ctx.db.insert("organizations", {
      name: "outra", slug: "org-rev-b", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const mkHuman = async (name: string, role: string) =>
      ctx.db.insert("teamMembers", {
        organizationId, userId: await ctx.db.insert("users", {}), name, role: role as any, type: "human", status: "active",
        createdAt: now, updatedAt: now,
      });
    const adminId = await mkHuman("Admin", "admin");
    const sellerId = await mkHuman("Vendedora", "agent");
    const aiId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Agente", role: "ai", type: "ai", status: "active", createdAt: now, updatedAt: now,
    });
    const key = async (teamMemberId: Id<"teamMembers">, raw: string, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("apiKeys", {
        organizationId, teamMemberId, name: raw, keyHash: await sha256Hex(raw), isActive: true, createdAt: now, ...extra,
      } as any);
    await key(adminId, KEY);
    await key(aiId, AI_KEY);
    await key(sellerId, SELLER_KEY);
    await key(sellerId, SELLER_AGENT_KEY, { actsAs: "agent" });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false,
      createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", phone: "5511988887777", whatsappNumber: "5511988887777",
      email: "cliente@example.test", tags: [], createdAt: now, updatedAt: now,
    });
    const mkLead = (assignedTo?: Id<"teamMembers">, title = "Lead") =>
      ctx.db.insert("leads", {
        organizationId, title, contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium",
        temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
        createdAt: now, updatedAt: now, ...(assignedTo ? { assignedTo } : {}),
      } as any);
    const leadId = await mkLead();
    const mkConv = (lead: Id<"leads">, extra: Record<string, unknown> = {}) =>
      ctx.db.insert("conversations", {
        organizationId, leadId: lead, channel: "webchat", status: "active", lastMessageAt: now - 1000,
        lastInboundAt: now - 1000, unreadCount: 0, messageCount: 0, createdAt: now, updatedAt: now, ...extra,
      } as any);
    const conversationId = await mkConv(leadId);
    return { organizationId, otherOrgId, adminId, sellerId, aiId, boardId, stageId, contactId, leadId, conversationId, mkLeadId: null };
  });
  const get = (path: string, key = KEY) => t.fetch(path, { method: "GET", headers: { "X-API-Key": key } });
  const post = (path: string, body: unknown, key = KEY) =>
    t.fetch(path, {
      method: "POST",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  return { t, ids, get, post };
}

const auditsOf = (t: any, conversationId: Id<"conversations">) =>
  t.run(async (ctx: any) =>
    ctx.db
      .query("auditLogs")
      .withIndex("by_entity", (q: any) => q.eq("entityType", "conversation").eq("entityId", conversationId))
      .collect()
  );

describe("ai-pause: agente só retoma a pausa que um agente fez", () => {
  test("pausa humana (Assumir) → agente tenta retomar = 409 human_owns_conversation → /send do agente continua 409", async () => {
    const { t, ids, post } = await seed();
    const c = ids.conversationId;
    expect((await post("/api/v1/conversations/assume", { conversationId: c })).status).toBe(200);
    const resume = await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, AI_KEY);
    expect(resume.status).toBe(409);
    const body = await resume.json();
    expect(body).toMatchObject({ code: "human_owns_conversation", ownerMemberId: ids.adminId });
    expect(body.error).toMatch(/Admin assumiu esta conversa/);
    const conv = await t.run(async (ctx) => ctx.db.get(c));
    expect(conv?.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);
    const send = await post("/api/v1/conversations/send", { conversationId: c, content: "oi" }, AI_KEY);
    expect(send.status).toBe(409);
    expect((await send.json()).code).toBe("human_owns_conversation");
  });

  test("pausa feita por pessoa sem dono (só o botão de pausa) também não é retomada pelo agente", async () => {
    const { ids, post } = await seed();
    const c = ids.conversationId;
    expect((await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: true })).status).toBe(200);
    const resume = await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, AI_KEY);
    expect(resume.status).toBe(409);
    expect(await resume.json()).toMatchObject({ code: "human_owns_conversation", ownerMemberId: null });
    // A pessoa retoma normalmente.
    expect((await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false })).status).toBe(200);
  });

  test("agente pausa e retoma a própria pausa; auditoria medium com apiKeyId", async () => {
    const { t, ids, post } = await seed();
    const c = ids.conversationId;
    expect(await (await post("/api/v1/conversations/ai-pause", { conversationId: c }, AI_KEY)).json()).toMatchObject({ paused: true });
    expect((await t.run(async (ctx) => ctx.db.get(c)))?.aiPausedByAgentId).toBe(ids.aiId);
    expect(await (await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, AI_KEY)).json()).toMatchObject({
      paused: false,
      changed: true,
    });
    const audits = (await auditsOf(t, c)).filter((a: any) => a.metadata?.via === "api");
    expect(audits).toHaveLength(2);
    for (const a of audits) {
      expect(a.severity).toBe("medium");
      expect(a.actorType).toBe("ai");
      expect(a.metadata.apiKeyId).toBeDefined();
    }
  });

  test("lead com uma pessoa: o agente não retoma nem a pausa dele", async () => {
    const { t, ids, post } = await seed();
    const c = ids.conversationId;
    await post("/api/v1/conversations/ai-pause", { conversationId: c }, AI_KEY);
    await t.run(async (ctx) => ctx.db.patch(ids.leadId, { assignedTo: ids.sellerId }));
    const resume = await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, AI_KEY);
    expect(resume.status).toBe(409);
    expect((await resume.json()).ownerMemberId).toBe(ids.sellerId);
  });

  test("chave de PESSOA com actsAs agent vale como agente", async () => {
    const { ids, post } = await seed();
    const c = ids.conversationId;
    await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: true });
    const asAgent = await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, SELLER_AGENT_KEY);
    expect(asAgent.status).toBe(409);
    expect((await asAgent.json()).code).toBe("human_owns_conversation");
    // A mesma pessoa com a chave normal retoma.
    expect((await post("/api/v1/conversations/ai-pause", { conversationId: c, paused: false }, SELLER_KEY)).status).toBe(200);
  });
});

describe("assume por agente: 409 quando uma pessoa está com a conversa", () => {
  test("conversa com outra pessoa como responsável = 409 com nextStep para leads/handoff", async () => {
    const { t, ids, post } = await seed({ modules: { departments: true } });
    await t.run(async (ctx) => ctx.db.patch(ids.conversationId, { assignedTo: ids.sellerId }));
    const res = await post("/api/v1/conversations/assume", { conversationId: ids.conversationId }, AI_KEY);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body).toMatchObject({ code: "human_owns_conversation", ownerMemberId: ids.sellerId });
    expect(body.nextStep).toMatch(/leads\/handoff/);
    expect((await t.run(async (ctx) => ctx.db.get(ids.conversationId)))?.assignedTo).toBe(ids.sellerId);
  });

  test("lead com uma pessoa e IA pausada = 409; sem pessoa = assume (assigned)", async () => {
    const { t, ids, post } = await seed({ modules: { departments: true } });
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.leadId, { assignedTo: ids.adminId });
      await ctx.db.patch(ids.conversationId, { aiPausedUntil: Number.MAX_SAFE_INTEGER });
    });
    const blocked = await post("/api/v1/conversations/assume", { conversationId: ids.conversationId }, AI_KEY);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).ownerMemberId).toBe(ids.adminId);
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.leadId, { assignedTo: undefined });
      await ctx.db.patch(ids.conversationId, { aiPausedUntil: undefined });
    });
    const ok = await post("/api/v1/conversations/assume", { conversationId: ids.conversationId }, AI_KEY);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ mode: "assigned", changed: true });
  });
});

describe("approvals/request: nível, tetos, note só no sino e carteira", () => {
  test("nível inbox:reply", () => {
    expect(ROUTE_PERMISSIONS["POST /api/v1/approvals/request"]).toEqual({ category: "inbox", level: "reply" });
  });

  test("teto global do ator: 10 por hora, mesmo em itens diferentes", async () => {
    const { t, ids, post } = await seed();
    const leads = await t.run(async (ctx) => {
      const out: Id<"leads">[] = [];
      for (let i = 0; i < 11; i++) {
        out.push(
          await ctx.db.insert("leads", {
            organizationId: ids.organizationId, title: `L${i}`, boardId: ids.boardId, stageId: ids.stageId, value: 0, currency: "BRL",
            priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
          } as any)
        );
      }
      return out;
    });
    for (let i = 0; i < 10; i++) {
      const res = await post("/api/v1/approvals/request", { kind: "custom", entityId: leads[i], note: `n${i}` }, AI_KEY);
      expect(res.status, `pedido ${i}`).toBe(201);
    }
    const over = await post("/api/v1/approvals/request", { kind: "custom", entityId: leads[10], note: "n" }, AI_KEY);
    expect(over.status).toBe(429);
    expect(over.headers.get("Retry-After")).toBeTruthy();
    expect((await over.json()).error).toMatch(/At most 10/);
  });

  test("URLs saem do note; a notificação nasce com data.leadId/contactId; push e Telegram sem o note", async () => {
    const { t, ids, post } = await seed();
    const res = await post(
      "/api/v1/approvals/request",
      { kind: "custom", entityId: ids.leadId, note: "Veja https://evil.example/x?y=1 e www.phish.test agora" },
      AI_KEY
    );
    expect(res.status).toBe(201);
    const n = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).find((x) => x.memberId === ids.adminId));
    expect(n?.body).toBe("Veja [link removido] e [link removido] agora");
    expect(n?.data).toMatchObject({ leadId: ids.leadId, contactId: ids.contactId });
    const audit = await t.run(async (ctx) =>
      ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "approval_request")).first()
    );
    expect((audit?.metadata as any)?.note).not.toMatch(/https?:|www\./);
    const push = buildPushPayload({
      notification: { _id: "n1", type: "approval_requested", title: n!.title, body: n!.body, organizationId: ids.organizationId, data: n!.data },
      appBaseUrl: "https://app.example.test",
      showPreview: true,
      renotify: false,
    });
    expect(push.notification.title).toContain(n!.title);
    expect(JSON.stringify(push)).not.toContain("link removido");
    const card = buildNotificationCard({
      notification: { _id: "n1", type: "approval_requested", title: n!.title, body: n!.body, createdAt: NOW, data: n!.data } as never,
      context: { orgName: "org", timezone: "America/Sao_Paulo", currency: "BRL", appBaseUrl: "https://app.example.test", discreet: false, now: NOW } as never,
    });
    expect(card.text).not.toContain("link removido");
    expect(stripUrls("a http://x.y/z b")).toBe("a [link removido] b");
  });

  test("destinatários pela carteira: quem não vê o lead não é avisado", async () => {
    const { t, ids, post } = await seed({ modules: { memberScope: true } });
    // Lead da Admin: a vendedora (restrita) não vê.
    const leadId = await t.run(async (ctx) => {
      await ctx.db.patch(ids.leadId, { assignedTo: ids.adminId });
      return ids.leadId;
    });
    const res = await post("/api/v1/approvals/request", { kind: "custom", entityId: leadId, note: "decidir" }, AI_KEY);
    expect(res.status).toBe(201);
    const notes = await t.run(async (ctx) => ctx.db.query("notifications").collect());
    expect(notes.map((x) => x.memberId)).toEqual([ids.adminId]);
    expect((await res.json()).notified).toBe(1);
  });
});

describe("leads/create: uma busca, na mesma transação", () => {
  test("e-mail de um contato e telefone de OUTRO = 409 ambiguous_contact com os dois ids; nada é criado", async () => {
    const { t, ids, post } = await seed();
    const otherId = await t.run(async (ctx) =>
      ctx.db.insert("contacts", {
        organizationId: ids.organizationId, firstName: "Outro", phone: "5511977776666", whatsappNumber: "5511977776666",
        tags: [], createdAt: NOW, updatedAt: NOW,
      })
    );
    const before = await t.run(async (ctx) => ({
      leads: (await ctx.db.query("leads").collect()).length,
      contacts: (await ctx.db.query("contacts").collect()).length,
    }));
    const res = await post("/api/v1/leads/create", {
      title: "Novo",
      contact: { email: "CLIENTE@Example.test", phone: "(11) 97777-6666" },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "ambiguous_contact", emailContactId: ids.contactId, phoneContactId: otherId });
    const after = await t.run(async (ctx) => ({
      leads: (await ctx.db.query("leads").collect()).length,
      contacts: (await ctx.db.query("contacts").collect()).length,
    }));
    expect(after).toEqual(before);
  });

  test("e-mail sem diferenciar caixa acha o contato; telefone de outro contato nunca é gravado nele", async () => {
    const { t, ids, post } = await seed({ modules: { memberScope: true } });
    // A vendedora (restrita) vê o contato "dela" (sem telefone); o telefone pedido é de um contato que ela não vê.
    const { mineId, foreignId } = await t.run(async (ctx) => {
      const mineId = await ctx.db.insert("contacts", {
        organizationId: ids.organizationId, firstName: "Dela", email: "dela@example.test", createdByMemberId: ids.sellerId,
        tags: [], createdAt: NOW, updatedAt: NOW,
      } as any);
      const foreignId = await ctx.db.insert("contacts", {
        organizationId: ids.organizationId, firstName: "Alheio", phone: "5511955554444", whatsappNumber: "5511955554444",
        tags: [], createdAt: NOW, updatedAt: NOW,
      });
      await ctx.db.insert("leads", {
        organizationId: ids.organizationId, title: "do admin", contactId: foreignId, boardId: ids.boardId, stageId: ids.stageId,
        assignedTo: ids.adminId, value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
        lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      } as any);
      return { mineId, foreignId };
    });
    const res = await post(
      "/api/v1/leads/create",
      { title: "Novo", contact: { email: "DELA@EXAMPLE.TEST", phone: "11 95555-4444" } },
      SELLER_KEY
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ contactId: mineId, contactCreated: false });
    const mine = await t.run(async (ctx) => ctx.db.get(mineId));
    expect(mine?.phone).toBeUndefined();
    expect(mine?.whatsappNumber).toBeUndefined();
    expect((await t.run(async (ctx) => ctx.db.get(foreignId)))?.firstName).toBe("Alheio");
  });
});

describe("fila do restrito: cursor nas fontes e hasMore quando uma fonte voltou cheia", () => {
  test("mais conversas que o recorte: paginar devolve todas, sem repetir", async () => {
    const { t, ids, get } = await seed({ modules: { memberScope: true } });
    const created = await t.run(async (ctx) => {
      const out: string[] = [];
      for (let i = 0; i < 9; i++) {
        out.push(
          await ctx.db.insert("conversations", {
            organizationId: ids.organizationId, leadId: ids.leadId, channel: "webchat", status: "active",
            lastMessageAt: NOW - 10_000 - i * 1000, assignedTo: ids.sellerId, unreadCount: 0, messageCount: 0,
            createdAt: NOW, updatedAt: NOW,
          } as any)
        );
      }
      return out;
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const q: string = `/api/v1/conversations?order=lastMessage&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await (await get(q, SELLER_KEY)).json();
      seen.push(...res.conversations.map((c: any) => c._id));
      if (!res.hasMore) break;
      cursor = res.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of created) expect(seen).toContain(id);
  });
});

describe("arquivos", () => {
  test("files/url: só anexo, documento de lead e foto de contato; o resto = 404", async () => {
    const { t, ids, get } = await seed();
    const [attachment, importFile] = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["oi"]));
      const mk = (fileType: any) =>
        ctx.db.insert("files", { organizationId: ids.organizationId, storageId, name: "a.txt", mimeType: "text/plain", size: 2, fileType, createdAt: NOW });
      return [await mk("message_attachment"), await mk("import_file")];
    });
    expect((await get(`/api/v1/files/url?fileId=${attachment}`)).status).toBe(200);
    expect((await get(`/api/v1/files/url?fileId=${importFile}`)).status).toBe(404);
  });

  test("files/url: anexo de mensagem exige inbox:view_own nas permissões efetivas (sem ela = 404); documento de lead segue", async () => {
    const { t, ids, get } = await seed();
    const [attachment, leadDoc] = await t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["oi"]));
      const mk = (fileType: any) =>
        ctx.db.insert("files", { organizationId: ids.organizationId, storageId, name: "a.txt", mimeType: "text/plain", size: 2, fileType, createdAt: NOW });
      // Chave do admin restrita a leads, sem caixa de entrada.
      const key = (await ctx.db.query("apiKeys").collect()).find((k) => k.name === KEY)!;
      await ctx.db.patch(key._id, {
        permissions: {
          leads: "view_all", contacts: "view", inbox: "none", tasks: "none", reports: "none",
          team: "none", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "none",
        },
      } as any);
      return [await mk("message_attachment"), await mk("lead_document")];
    });
    expect((await get(`/api/v1/files/url?fileId=${attachment}`)).status).toBe(404);
    expect((await get(`/api/v1/files/url?fileId=${leadDoc}`)).status).toBe(200);
  });

  test("POST /files grava o tamanho e o tipo REAIS do blob, não os declarados", async () => {
    const { t, post } = await seed();
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["abc"], { type: "text/plain" })));
    // O tipo real vem de `_storage.contentType` (gravado pelo upload); sem ele vale o declarado.
    const real = await t.run(async (ctx) => (await ctx.db.system.get(storageId))?.contentType);
    const res = await post("/api/v1/files", { storageId, name: "nota.txt", mimeType: "text/csv", size: 999, fileType: "message_attachment" });
    expect(res.status).toBe(201);
    const body = await res.json();
    const expected = { size: 3, mimeType: real ?? "text/csv" };
    expect(body).toMatchObject(expected);
    const file = await t.run(async (ctx) => ctx.db.get(body.fileId as Id<"files">));
    expect(file).toMatchObject(expected);
  });

  test("POST /files acima do limite (pelo tamanho real) = 400 e o blob é apagado", async () => {
    const { t, post } = await seed();
    const big = new Uint8Array(11 * 1024 * 1024);
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob([big], { type: "image/png" })));
    const res = await post("/api/v1/files", { storageId, name: "foto.png", mimeType: "image/png", size: 10, fileType: "message_attachment" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/muito grande/);
    const blob = await t.run(async (ctx) => ctx.db.system.get(storageId));
    expect(blob).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.db.query("files").collect()).length)).toBe(0);
  });

  test("POST /files: lead de outra org = 404 também para quem vê tudo", async () => {
    const { t, ids, post } = await seed();
    const foreignLead = await t.run(async (ctx) => {
      const b = await ctx.db.insert("boards", { organizationId: ids.otherOrgId, name: "F", color: "#000", isDefault: true, order: 0, createdAt: NOW, updatedAt: NOW });
      const s = await ctx.db.insert("stages", { organizationId: ids.otherOrgId, boardId: b, name: "N", color: "#000", order: 0, isClosedWon: false, isClosedLost: false, createdAt: NOW, updatedAt: NOW });
      return ctx.db.insert("leads", {
        organizationId: ids.otherOrgId, title: "alheio", boardId: b, stageId: s, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
        tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: NOW, createdAt: NOW, updatedAt: NOW,
      } as any);
    });
    const storageId = await t.run(async (ctx) => ctx.storage.store(new Blob(["abc"], { type: "text/plain" })));
    const res = await post("/api/v1/files", { storageId, name: "n.txt", mimeType: "text/plain", size: 3, fileType: "lead_document", leadId: foreignLead });
    expect(res.status).toBe(404);
  });
});
