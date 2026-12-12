/// <reference types="vite/client" />
/**
 * Feed de eventos para puxar (frente M): gravação só com o feed ligado (custo zero desligado), payload mascarado,
 * mesmo id do webhook, `GET /api/v1/events` (cursor sem pular/duplicar no mesmo ms, `after=now`, permissão por área,
 * carteira restrita = 403, desligado = 409), interruptor da tela e limpeza por retenção.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import { EVENT_FEED_RETENTION_DAYS, EVENT_FEED_SETTLE_MS, type WebhookEventName } from "./lib/webhookEvents";
import { DEFAULT_PERMISSIONS, type Permissions } from "./lib/permissions";
import { EVENT_FEED_CLEANUP_BATCH } from "./eventFeed";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 11, 15);
const ADMIN_KEY = "hnb_test_feed_admin_0001";
const CONTACTS_KEY = "hnb_test_feed_contacts_0001";
const AGENT_KEY = "hnb_test_feed_agent_0001";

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

const NONE = Object.fromEntries(Object.keys(DEFAULT_PERMISSIONS.admin).map((k) => [k, "none"])) as unknown as Permissions;

async function seed(opts: { feed?: boolean; memberScope?: boolean } = {}) {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.memberScope ? { modules: { memberScope: true } } : {}) },
      createdAt: now,
      updatedAt: now,
    });
    const adminUser = await ctx.db.insert("users", { email: "admin@exemplo.test" });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUser, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const agentUser = await ctx.db.insert("users", { email: "agente@exemplo.test" });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, userId: agentUser, name: "Agente", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: adminId, name: "admin", keyHash: await sha256Hex(ADMIN_KEY), isActive: true, createdAt: now });
    await ctx.db.insert("apiKeys", {
      organizationId, teamMemberId: adminId, name: "só contatos", keyHash: await sha256Hex(CONTACTS_KEY), isActive: true, createdAt: now,
      permissions: { ...NONE, contacts: "view" } as any,
    });
    await ctx.db.insert("apiKeys", { organizationId, teamMemberId: agentId, name: "agente", keyHash: await sha256Hex(AGENT_KEY), isActive: true, createdAt: now });
    if (opts.feed) await ctx.db.insert("eventFeedSettings", { organizationId, enabled: true, updatedAt: now });
    return { organizationId, adminId, adminUser, agentUser };
  });
  return { t, ...ids };
}

async function emit(t: ReturnType<typeof convexTest>, organizationId: Id<"organizations">, event: WebhookEventName, payload: unknown) {
  return await t.run(async (ctx) => scheduleWebhookEvent(ctx as any, { organizationId, event, payload }));
}

async function feedRows(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => ctx.db.query("eventFeed").collect());
}

async function poll(t: ReturnType<typeof convexTest>, query: string, key = ADMIN_KEY) {
  const res = await t.fetch(`/api/v1/events${query}`, { method: "GET", headers: { "X-API-Key": key } });
  return { status: res.status, body: (await res.json()) as any };
}

describe("gravação pela porta", () => {
  test("feed desligado: nenhuma linha gravada e nada agendado (custo zero)", async () => {
    const { t, organizationId } = await seed();
    expect(await emit(t, organizationId, "lead.created", { leadId: "l1" })).toBe(false);
    expect(await emit(t, organizationId, "contact.opted_out", { phone: "5581999992929" })).toBe(false);
    expect(await feedRows(t)).toHaveLength(0);
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.filter((j) => j.name.includes("triggerWebhooks"))).toHaveLength(0);
  });

  test("feed ligado: grava mascarado; webhook e feed levam o MESMO eventId", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await t.run(async (ctx) => {
      await ctx.db.insert("webhooks", { organizationId, name: "h", url: "https://example.test/h", events: ["*"], secret: "s", isActive: true, createdAt: Date.now() });
    });
    expect(await emit(t, organizationId, "contact.opted_out", { phone: "5581999992929", source: "manual" })).toBe(true);
    const [row] = await feedRows(t);
    expect(row.event).toBe("contact.opted_out");
    expect(row.payload).toEqual({ phone: "•••••••••2929", source: "manual" });
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const job = jobs.find((j) => j.name.includes("internalEnqueueEvent"))!;
    const args = job.args[0] as { eventId: string; payload: { phone: string } };
    expect(args.eventId).toBe(row.eventId);
    // O enfileiramento (`internalEnqueueEvent`) decide o mascaramento por webhook (`redactPii`); o job leva o payload original.
    expect(args.payload.phone).toBe("5581999992929");
  });

  test("message.status_updated (volume alto) nunca vai ao feed", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await emit(t, organizationId, "message.status_updated", { messageId: "m1", status: "read" });
    expect(await feedRows(t)).toHaveLength(0);
  });
});

describe("GET /api/v1/events", () => {
  test("feed desligado = 409 event_feed_disabled", async () => {
    const { t } = await seed();
    const r = await poll(t, "");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("event_feed_disabled");
  });

  test("cursor não pula nem repete com vários eventos no MESMO milissegundo", async () => {
    const { t, organizationId } = await seed({ feed: true });
    const expected: string[] = [];
    await t.run(async (ctx) => {
      const base = Date.now() - 60_000;
      const times = [base, base + 1, base + 1, base + 1, base + 1, base + 1, base + 2, base + 2];
      for (let i = 0; i < times.length; i++) {
        const eventId = `evt_test_${i}`;
        expected.push(eventId);
        await ctx.db.insert("eventFeed", { organizationId, eventId, event: "lead.updated", payload: { i }, createdAt: times[i] });
      }
    });
    const seen: string[] = [];
    let cursor = "";
    for (let page = 0; page < 10; page++) {
      const r = await poll(t, `?limit=2${cursor ? `&after=${cursor}` : ""}`);
      expect(r.status).toBe(200);
      for (const e of r.body.events) seen.push(e.id);
      cursor = r.body.nextCursor;
      if (!r.body.hasMore && r.body.events.length === 0) break;
    }
    expect(seen).toEqual(expected);
    // Novo evento depois: o mesmo cursor devolve só ele.
    await emit(t, organizationId, "lead.created", { leadId: "l9" });
    vi.setSystemTime(NOW + EVENT_FEED_SETTLE_MS + 1);
    const next = await poll(t, `?after=${cursor}`);
    expect(next.body.events.map((e: any) => e.type)).toEqual(["lead.created"]);
    expect(next.body.events[0].data).toEqual({ leadId: "l9" });
  });

  test("janela de consolidação: evento com menos de 5 s ainda não aparece", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await emit(t, organizationId, "lead.created", { leadId: "l1" });
    expect((await poll(t, "")).body.events).toHaveLength(0);
    vi.setSystemTime(NOW + EVENT_FEED_SETTLE_MS + 1);
    expect((await poll(t, "")).body.events).toHaveLength(1);
  });

  test("after=now ignora o passado e entrega o que vem depois", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await emit(t, organizationId, "lead.created", { leadId: "antigo" });
    vi.setSystemTime(NOW + 60_000);
    const first = await poll(t, "?after=now");
    expect(first.body.events).toHaveLength(0);
    await emit(t, organizationId, "lead.created", { leadId: "novo" });
    vi.setSystemTime(NOW + 120_000);
    const second = await poll(t, `?after=${first.body.nextCursor}`);
    expect(second.body.events.map((e: any) => e.data.leadId)).toEqual(["novo"]);
  });

  test("permissão por área: chave só de contatos recebe só contact.*; pedir lead.* = 403", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await emit(t, organizationId, "lead.created", { leadId: "l1" });
    await emit(t, organizationId, "contact.created", { contactId: "c1", source: "app" });
    vi.setSystemTime(NOW + 10_000);
    const r = await poll(t, "", CONTACTS_KEY);
    expect(r.status).toBe(200);
    expect(r.body.events.map((e: any) => e.type)).toEqual(["contact.created"]);
    expect((await poll(t, "?types=lead.created", CONTACTS_KEY)).status).toBe(403);
    // Admin lê os dois e filtra por tipo no servidor.
    const admin = await poll(t, "?types=lead.created");
    expect(admin.body.events.map((e: any) => e.type)).toEqual(["lead.created"]);
  });

  test("permissão EFETIVA (chave ∩ membro): chave de agente que pede settings:manage não lê export.*", async () => {
    const { t, organizationId } = await seed({ feed: true });
    const key = "hnb_test_feed_wide_0001";
    await t.run(async (ctx) => {
      const agent = (await ctx.db.query("teamMembers").collect()).find((m) => m.role === "agent")!;
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: agent._id, name: "larga", keyHash: await sha256Hex(key), isActive: true, createdAt: Date.now(),
        permissions: { ...NONE, contacts: "view", settings: "manage" } as any,
      });
    });
    expect((await poll(t, "?types=export.completed", key)).status).toBe(403);
    expect((await poll(t, "?types=export.completed")).status).toBe(200); // admin lê
  });

  test("chave sem nenhuma área legível = 403 (a rota é 'authenticated', o filtro é do handler)", async () => {
    const { t, organizationId, adminId } = await seed({ feed: true });
    const key = "hnb_test_feed_none_0001";
    await t.run(async (ctx) => {
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: adminId, name: "nada", keyHash: await sha256Hex(key), isActive: true, createdAt: Date.now(),
        permissions: NONE as any,
      });
    });
    expect((await poll(t, "", key)).status).toBe(403);
  });

  test("tipos inválidos: desconhecido = 400 com sugestão; evento só de webhook = 400; cursor inválido = 400", async () => {
    const { t } = await seed({ feed: true });
    const unknown = await poll(t, "?types=lead.creatd");
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toContain("lead.created");
    expect((await poll(t, "?types=message.status_updated")).status).toBe(400);
    expect((await poll(t, "?types=group.message.received")).status).toBe(400);
    const reserved = await poll(t, "?types=webhook.test");
    expect(reserved.status).toBe(400);
    expect(reserved.body.error).toContain("webhook.test");
    expect((await poll(t, "?after=xyz")).status).toBe(400);
  });

  test("carteira por responsável restrita = 403 (o feed é para quem vê a org inteira)", async () => {
    const { t } = await seed({ feed: true, memberScope: true });
    const r = await poll(t, "", AGENT_KEY);
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/carteira/);
    expect((await poll(t, "")).status).toBe(200); // admin segue lendo
  });

  test("GET /api/v1/events/types devolve o catálogo com o que a chave lê", async () => {
    const { t } = await seed();
    const res = await t.fetch("/api/v1/events/types", { method: "GET", headers: { "X-API-Key": CONTACTS_KEY } });
    const body = (await res.json()) as any;
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(body.events.map((e: any) => [e.name, e]));
    expect(byName["contact.created"].readable).toBe(true);
    expect(byName["lead.created"].readable).toBe(false);
    expect(byName["contact.opted_out"].piiFields).toEqual(["phone"]);
    expect(byName["message.status_updated"].feed).toBe(false);
    expect(byName["message.status_updated"].optIn).toBe(true);
    expect(byName["message.send_failed"].optIn).toBe(false);
    expect(byName["group.message.received"].feed).toBe(false);
    expect(byName["webhook.test"]).toBeUndefined();
  });
});

describe("interruptor e retenção", () => {
  test("ligar exige settings:manage; admin liga com auditoria high", async () => {
    const { t, organizationId, adminUser, agentUser } = await seed();
    await expect(
      t.withIdentity({ subject: `${agentUser}|s1` }).mutation(api.eventFeed.setEventFeedEnabled, { organizationId, enabled: true })
    ).rejects.toThrow(/Permissão insuficiente/);
    const asAdmin = t.withIdentity({ subject: `${adminUser}|s1` });
    await asAdmin.mutation(api.eventFeed.setEventFeedEnabled, { organizationId, enabled: true });
    expect((await asAdmin.query(api.eventFeed.getEventFeedSettings, { organizationId }))?.enabled).toBe(true);
    const audit = await t.run(async (ctx) => ctx.db.query("auditLogs").collect());
    expect(audit.some((a) => a.severity === "high" && /feed de eventos/.test(a.description ?? ""))).toBe(true);
    // Ligado: a próxima emissão grava.
    await emit(t, organizationId, "lead.created", { leadId: "l1" });
    expect(await feedRows(t)).toHaveLength(1);
  });

  test("limpeza apaga só o que passou da retenção, em lotes que se re-agendam", async () => {
    const { t, organizationId } = await seed({ feed: true });
    const old = NOW - (EVENT_FEED_RETENTION_DAYS + 1) * 86_400_000;
    await t.run(async (ctx) => {
      for (let i = 0; i < EVENT_FEED_CLEANUP_BATCH + 3; i++) {
        await ctx.db.insert("eventFeed", { organizationId, eventId: `old_${i}`, event: "lead.updated", payload: {}, createdAt: old });
      }
      await ctx.db.insert("eventFeed", { organizationId, eventId: "recent", event: "lead.updated", payload: {}, createdAt: NOW - 1000 });
    });
    const first = await t.mutation(internal.eventFeed.internalCleanupEventFeed, {});
    expect(first).toEqual({ deleted: EVENT_FEED_CLEANUP_BATCH, more: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await feedRows(t);
    expect(left.map((r) => r.eventId)).toEqual(["recent"]);
  });

  test("uma cadeia por vez: cron com cadeia viva pula; elo com token velho para", async () => {
    const { t, organizationId } = await seed({ feed: true });
    const old = NOW - (EVENT_FEED_RETENTION_DAYS + 1) * 86_400_000;
    await t.run(async (ctx) => {
      for (let i = 0; i < EVENT_FEED_CLEANUP_BATCH * 2 + 1; i++) {
        await ctx.db.insert("eventFeed", { organizationId, eventId: `old_${i}`, event: "lead.updated", payload: {}, createdAt: old });
      }
    });
    expect(await t.mutation(internal.eventFeed.internalCleanupEventFeed, {})).toEqual({ deleted: EVENT_FEED_CLEANUP_BATCH, more: true });
    // Cron de novo antes do fim da cadeia: não abre outra.
    expect(await t.mutation(internal.eventFeed.internalCleanupEventFeed, {})).toEqual({ deleted: 0, more: false, skipped: true });
    // Elo com token que não é o atual (job duplicado/antigo): para sem apagar.
    expect(await t.mutation(internal.eventFeed.internalCleanupEventFeed, { token: "velho" })).toEqual({ deleted: 0, more: false, skipped: true });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await feedRows(t)).toHaveLength(0);
    // Cadeia terminou e liberou: o próximo cron roda normalmente.
    expect(await t.mutation(internal.eventFeed.internalCleanupEventFeed, {})).toEqual({ deleted: 0, more: false });
  });
});
