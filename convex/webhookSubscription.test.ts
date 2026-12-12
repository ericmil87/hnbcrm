/// <reference types="vite/client" />
// @vitest-environment node
/**
 * Inscrição de webhook × catálogo (frente M) sobre a entrega do #289: nome desconhecido NOVO é recusado com sugestão,
 * `webhook.test` é reservado, o que a inscrição já tinha continua salvo; `redactPii` nasce ligado em webhook novo (os
 * antigos ficam como estão). A máscara acontece no enfileiramento (`internalEnqueueEvent`), antes de montar e assinar o
 * corpo: no máximo duas variantes em `webhookPayloads`. O id do evento é o da porta: corpo `id` = `X-HNBCRM-Event-Id` =
 * linha do feed. Sem rede real: `safeFetch` com conector falso.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { createHmac } from "node:crypto";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { setSafeFetchDepsForTests } from "./lib/safeFetchNode";
import type { SafeFetchConnectRequest } from "./lib/safeFetch";
import { scheduleWebhookEvent } from "./lib/webhookDispatch";
import type { WebhookEventName } from "./lib/webhookEvents";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_KEY = btoa("K".repeat(32));
const SECRET = "segredo-legado-em-texto-puro-123";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
  vi.stubEnv("CHANNEL_ENCRYPTION_KEY", TEST_KEY);
});
afterEach(() => {
  setSafeFetchDepsForTests(null);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Conector falso: guarda cada POST (URL, cabeçalhos, corpo) e responde 200. */
function fakeNet() {
  const calls: Array<SafeFetchConnectRequest & { url: URL }> = [];
  setSafeFetchDepsForTests({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    connect: async (req) => {
      calls.push(req as SafeFetchConnectRequest & { url: URL });
      return {
        status: 200,
        headers: { "content-type": "text/plain" },
        body: (async function* () {
          yield new TextEncoder().encode("ok");
        })(),
        cancel: () => {},
      };
    },
  });
  return calls;
}

async function seed(opts: { feed?: boolean } = {}) {
  const t = trackT(convexTest(schema, modules));
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "admin@exemplo.test" });
    await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    if (opts.feed) await ctx.db.insert("eventFeedSettings", { organizationId, enabled: true, updatedAt: now });
    return { organizationId, userId };
  });
  return { t, asAdmin: t.withIdentity({ subject: `${ids.userId}|s1` }), ...ids };
}

type T = Awaited<ReturnType<typeof seed>>["t"];

const base = { name: "Hook", url: "https://hooks.exemplo.com/in" };

async function legacyHook(t: T, organizationId: Id<"organizations">, extra: Record<string, unknown>) {
  return await t.run((ctx) =>
    ctx.db.insert("webhooks", { organizationId, ...base, secret: SECRET, isActive: true, createdAt: Date.now(), ...extra } as any)
  );
}

/** Emite pela porta única (como qualquer mutation do CRM) e drena a fila até o POST. */
async function emitAndDrain(t: T, organizationId: Id<"organizations">, event: WebhookEventName, payload: unknown) {
  await t.run(async (ctx) => {
    await scheduleWebhookEvent(ctx, { organizationId, event, payload });
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

describe("validação dos nomes na inscrição", () => {
  test("nome desconhecido em webhook novo é recusado com a sugestão mais próxima", async () => {
    const { t, asAdmin, organizationId } = await seed();
    await expect(
      asAdmin.action(api.webhooks.createWebhookWithSecret, { organizationId, ...base, events: ["lead.created", "campaign.cancelled"] })
    ).rejects.toThrow(/você quis dizer "campaign.canceled"/);
    expect(await t.run(async (ctx) => ctx.db.query("webhooks").collect())).toHaveLength(0);
  });

  test("webhook.test é reservado: não dá para assinar (criar nem editar)", async () => {
    const { t, asAdmin, organizationId } = await seed();
    await expect(
      asAdmin.action(api.webhooks.createWebhookWithSecret, { organizationId, ...base, events: ["webhook.test"] })
    ).rejects.toThrow(/webhook.test/);
    const legacyId = await legacyHook(t, organizationId, { events: ["lead.created"] });
    await expect(
      asAdmin.mutation(api.webhooks.updateWebhook, { webhookId: legacyId, events: ["lead.created", "webhook.test"] })
    ).rejects.toThrow(/webhook.test/);
  });

  test("webhook novo nasce com redactPii ligado (segredo do servidor); o nome inválido antigo continua salvo ao editar", async () => {
    const { t, asAdmin, organizationId } = await seed();
    const { webhookId, secret } = await asAdmin.action(api.webhooks.createWebhookWithSecret, { organizationId, ...base, events: ["*"] });
    expect(secret).toMatch(/^whsec_/);
    expect((await t.run(async (ctx) => ctx.db.get(webhookId)))?.redactPii).toBe(true);
    const off = await asAdmin.action(api.webhooks.createWebhookWithSecret, { organizationId, ...base, events: ["*"], redactPii: false });
    expect((await t.run(async (ctx) => ctx.db.get(off.webhookId)))?.redactPii).toBe(false);

    // Webhook antigo (antes do catálogo) com nome que nunca existiu e sem redactPii.
    const legacyId = await legacyHook(t, organizationId, { events: ["contact.criado"] });
    await asAdmin.mutation(api.webhooks.updateWebhook, { webhookId: legacyId, events: ["contact.criado", "lead.created"] });
    await expect(
      asAdmin.mutation(api.webhooks.updateWebhook, { webhookId: legacyId, events: ["contact.criado", "lead.criado"] })
    ).rejects.toThrow(/lead.criado/);
    const legacy = await t.run(async (ctx) => ctx.db.get(legacyId));
    expect(legacy?.events).toEqual(["contact.criado", "lead.created"]);
    expect(legacy?.redactPii).toBeUndefined();
  });
});

describe("entrega pela porta × #289", () => {
  test("id único: corpo `id` = X-HNBCRM-Event-Id = linha do feed; assinatura v1 sobre o corpo mascarado", async () => {
    const { t, organizationId } = await seed({ feed: true });
    await legacyHook(t, organizationId, { events: ["contact.opted_out"], redactPii: true });
    const calls = fakeNet();
    await emitAndDrain(t, organizationId, "contact.opted_out", { phone: "5581999992929", source: "manual" });

    expect(calls).toHaveLength(1);
    const body = calls[0].body!;
    const parsed = JSON.parse(body);
    const [feedRow] = await t.run((ctx) => ctx.db.query("eventFeed").collect());
    expect(parsed.id).toBe(feedRow.eventId);
    expect(calls[0].headers["X-HNBCRM-Event-Id"]).toBe(feedRow.eventId);
    expect(parsed.data).toEqual({ phone: "•••••••••2929", source: "manual" });
    expect(feedRow.payload).toEqual(parsed.data);
    const ts = calls[0].headers["X-HNBCRM-Timestamp"];
    expect(calls[0].headers["X-HNBCRM-Signature"]).toBe(`v1=${createHmac("sha256", SECRET).update(`${ts}.${body}`).digest("hex")}`);
    const [delivery] = await t.run((ctx) => ctx.db.query("webhookDeliveries").collect());
    expect(delivery.eventId).toBe(feedRow.eventId);
  });

  test("mascarado e completo no mesmo evento: duas variantes gravadas, cada entrega aponta para a sua", async () => {
    const { t, organizationId } = await seed();
    const maskedId = await legacyHook(t, organizationId, { events: ["*"], redactPii: true, url: "https://hooks.exemplo.com/a" });
    await legacyHook(t, organizationId, { events: ["*"], redactPii: true, url: "https://hooks.exemplo.com/b" });
    const fullId = await legacyHook(t, organizationId, { events: ["*"], url: "https://hooks.exemplo.com/c" }); // antigo: completo
    const calls = fakeNet();
    await emitAndDrain(t, organizationId, "task.comment_added", { taskId: "t1", content: "ligar para 5581999992929", authorEmail: "a@b.co" });

    const payloads = await t.run((ctx) => ctx.db.query("webhookPayloads").collect());
    expect(payloads).toHaveLength(2);
    expect(new Set(payloads.map((p) => p.eventId)).size).toBe(1);
    const deliveries = await t.run((ctx) => ctx.db.query("webhookDeliveries").collect());
    expect(deliveries).toHaveLength(3);
    const bodyOf = (webhookId: Id<"webhooks">) => {
      const d = deliveries.find((x) => x.webhookId === webhookId)!;
      return JSON.parse(payloads.find((p) => p._id === d.payloadId)!.body);
    };
    expect(bodyOf(maskedId).data).toEqual({ taskId: "t1" });
    expect(bodyOf(fullId).data).toEqual({ taskId: "t1", content: "ligar para 5581999992929", authorEmail: "a@b.co" });

    expect(calls).toHaveLength(3);
    for (const c of calls) {
      const data = JSON.parse(c.body!).data;
      if (c.url.toString().endsWith("/c")) expect(data.content).toContain("5581999992929");
      else expect(JSON.stringify(data)).not.toMatch(/5581999992929|a@b\.co|ligar/);
    }
  });

  test("só uma variante tem destinatário: uma linha de corpo", async () => {
    const { t, organizationId } = await seed();
    await legacyHook(t, organizationId, { events: ["lead.created"], redactPii: true });
    fakeNet();
    await emitAndDrain(t, organizationId, "lead.created", { leadId: "l1", title: "Ana Souza" });
    const payloads = await t.run((ctx) => ctx.db.query("webhookPayloads").collect());
    expect(payloads).toHaveLength(1);
    expect(JSON.parse(payloads[0].body).data).toEqual({ leadId: "l1" });
  });

  test("webhook antigo (sem redactPii) segue recebendo o payload de antes", async () => {
    const { t, organizationId } = await seed();
    await legacyHook(t, organizationId, { events: ["contact.opted_out"] });
    const calls = fakeNet();
    await emitAndDrain(t, organizationId, "contact.opted_out", { phone: "5581999992929", source: "manual" });
    expect(JSON.parse(calls[0].body!).data.phone).toBe("5581999992929");
  });

  test("\"*\" não recebe o evento opt-in; quem o lista pelo nome recebe", async () => {
    const { t, organizationId } = await seed();
    await legacyHook(t, organizationId, { events: ["*"], url: "https://hooks.exemplo.com/todos" });
    await legacyHook(t, organizationId, { events: ["message.status_updated"], url: "https://hooks.exemplo.com/recibos" });
    const calls = fakeNet();
    await emitAndDrain(t, organizationId, "message.status_updated", { messageId: "m1", messageIds: ["m1"], status: "read" });
    expect(calls.map((c) => c.url.pathname)).toEqual(["/recibos"]);
  });
});

describe("internalEnqueueEvent direto (jobs antigos sem eventId)", () => {
  test("sem eventId: gera um evt_ de reserva", async () => {
    const { t, organizationId } = await seed();
    await legacyHook(t, organizationId, { events: ["*"] });
    const n = await t.mutation(internal.webhookTrigger.internalEnqueueEvent, { organizationId, event: "lead.created", payload: { leadId: "l1" } });
    expect(n).toBe(1);
    const [p] = await t.run((ctx) => ctx.db.query("webhookPayloads").collect());
    expect(p.eventId).toMatch(/^evt_/);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });
});
