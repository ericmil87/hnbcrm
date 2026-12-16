/// <reference types="vite/client" />
// @vitest-environment node
/**
 * Webhooks de saída (rodada de segurança, frente L): SSRF/transporte, segredo
 * gerado no servidor e fora das listagens, assinatura v1 + legado, fila com
 * backoff, desativação automática e permissão. Nenhuma rede real: o
 * `safeFetch` recebe um conector falso (`setSafeFetchDepsForTests`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { createHmac } from "node:crypto";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { setSafeFetchDepsForTests } from "./lib/safeFetchNode";
import type { SafeFetchConnectRequest, SafeFetchDeps } from "./lib/safeFetch";
import {
  buildWebhookBody,
  buildWebhookHeaders,
  classifyDeliveryFailure,
  formatWebhookSecret,
  generateWebhookSecret,
  nextRetryDelayMs,
  shouldAutoDisable,
  validateWebhookUrl,
  WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS,
  WEBHOOK_DELIVERY_RETENTION_MS,
  WEBHOOK_DRAIN_BUDGET_MS,
  WEBHOOK_LEASE_MS,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_MAX_REDIRECTS,
  WEBHOOK_RETRY_DELAYS_MS,
  WEBHOOK_TIMEOUT_MS,
  WEBHOOK_WORKER_STALE_MS,
} from "./lib/webhookDelivery";
import { getDeliveryState, scheduleWorker } from "./lib/webhookQueue";
import { webhookFetchOptions } from "./webhookDeliveryNode";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEST_KEY = btoa("K".repeat(32));
const LEGACY_SECRET = "segredo-legado-em-texto-puro-123";

type T = ReturnType<typeof convexTest>;

// ---------------------------------------------------------------------------
// Regras puras
// ---------------------------------------------------------------------------

describe("URL do webhook (SSRF)", () => {
  const forbidden: [string, RegExp][] = [
    ["http://hooks.exemplo.com.br/x", /https/],
    ["https://127.0.0.1/x", /rede interna/],
    ["https://169.254.169.254/latest/meta-data", /rede interna/],
    ["https://10.0.0.5/x", /rede interna/],
    ["https://192.168.0.10/x", /rede interna/],
    ["https://172.16.3.4/x", /rede interna/],
    ["https://[::1]/x", /rede interna/],
    ["https://[fd00::1]/x", /rede interna/],
    ["https://localhost/x", /não é público/],
    ["https://metadata.google.internal/x", /não é público/],
    ["https://servidor/x", /não é público/],
    ["https://2130706433/x", /formato não aceito/],
    ["https://0x7f.1/x", /formato não aceito/],
    ["https://user:senha@exemplo.com/x", /usuário e senha/],
    ["https://exemplo.com:22/x", /Porta/],
    ["ftp://exemplo.com/x", /https/],
    ["file:///etc/passwd", /https|inválido/],
    ["", /inválido/],
  ];
  test.each(forbidden)("recusa %s", (url, msg) => {
    const r = validateWebhookUrl(url);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(msg);
  });

  test("aceita https público, inclusive porta alta", () => {
    expect(validateWebhookUrl("https://hooks.exemplo.com.br/hnbcrm")).toEqual({
      ok: true,
      url: "https://hooks.exemplo.com.br/hnbcrm",
      insecure: false,
    });
    expect(validateWebhookUrl("https://exemplo.com:8443/x").ok).toBe(true);
  });

  test("http legado só com a flag, e destino interno continua proibido", () => {
    expect(validateWebhookUrl("http://hooks.exemplo.com/x", { allowLegacyHttp: true })).toMatchObject({ ok: true, insecure: true });
    expect(validateWebhookUrl("http://127.0.0.1/x", { allowLegacyHttp: true }).ok).toBe(false);
    expect(validateWebhookUrl("http://169.254.169.254/x", { allowLegacyHttp: true }).ok).toBe(false);
  });
});

describe("assinatura", () => {
  const body = buildWebhookBody({ eventId: "evt_1", event: "lead.created", timestamp: 1, data: { leadId: "l1" } });

  test("corpo tem o id do evento e os campos de sempre", () => {
    expect(JSON.parse(body)).toEqual({ id: "evt_1", event: "lead.created", timestamp: 1, data: { leadId: "l1" } });
  });

  test("legado idêntico ao de antes e v1 sobre `${timestamp}.${corpo}`", async () => {
    const h = await buildWebhookHeaders({
      body,
      event: "lead.created",
      eventId: "evt_1",
      deliveryId: "d1",
      timestampSec: 1_765_000_000,
      secret: "s3cr3t",
    });
    expect(h["X-Webhook-Signature"]).toBe(`sha256=${createHmac("sha256", "s3cr3t").update(body).digest("hex")}`);
    expect(h["X-Webhook-Event"]).toBe("lead.created");
    expect(h["X-HNBCRM-Signature"]).toBe(
      `v1=${createHmac("sha256", "s3cr3t").update(`1765000000.${body}`).digest("hex")}`
    );
    expect(h["X-HNBCRM-Timestamp"]).toBe("1765000000");
    expect(h["X-HNBCRM-Event-Id"]).toBe("evt_1");
    expect(h["X-HNBCRM-Delivery-Id"]).toBe("d1");
  });

  test("rotação: duas assinaturas v1 (nova, anterior); legado só com a atual", async () => {
    const h = await buildWebhookHeaders({
      body,
      event: "e",
      eventId: "evt_1",
      deliveryId: "d1",
      timestampSec: 10,
      secret: "novo",
      previousSecret: "velho",
    });
    const [a, b] = h["X-HNBCRM-Signature"].split(",");
    expect(a).toBe(`v1=${createHmac("sha256", "novo").update(`10.${body}`).digest("hex")}`);
    expect(b).toBe(`v1=${createHmac("sha256", "velho").update(`10.${body}`).digest("hex")}`);
    expect(h["X-Webhook-Signature"]).toBe(`sha256=${createHmac("sha256", "novo").update(body).digest("hex")}`);
  });
});

describe("segredo, backoff e desativação", () => {
  test("segredo do servidor: 32 bytes, whsec_ + base64url, nunca repete", () => {
    expect(() => formatWebhookSecret(new Uint8Array(16))).toThrow();
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  test("6 tentativas: 0 s, 30 s, 5 min, 30 min, 2 h, 6 h", () => {
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(6);
    expect([1, 2, 3, 4, 5].map(nextRetryDelayMs)).toEqual([...WEBHOOK_RETRY_DELAYS_MS]);
    expect(nextRetryDelayMs(6)).toBeNull();
  });

  test("veredito da tentativa: 3xx, prazo e URL/IP não repetem; 302/303 = entregue", () => {
    expect(classifyDeliveryFailure("HTTP_STATUS", 302)).toEqual({ delivered: true, retry: false });
    expect(classifyDeliveryFailure("HTTP_STATUS", 303)).toEqual({ delivered: true, retry: false });
    for (const s of [301, 307, 308]) expect(classifyDeliveryFailure("HTTP_STATUS", s)).toEqual({ delivered: false, retry: false });
    for (const c of ["TIMEOUT", "TOO_MANY_REDIRECTS", "SCHEME", "IP_BLOCKED", "HOST_BLOCKED", "PORT"] as const) {
      expect(classifyDeliveryFailure(c)).toEqual({ delivered: false, retry: false });
    }
    expect(classifyDeliveryFailure("HTTP_STATUS", 503)).toEqual({ delivered: false, retry: true });
    expect(classifyDeliveryFailure("NETWORK")).toEqual({ delivered: false, retry: true });
    expect(classifyDeliveryFailure("DNS_FAILED")).toEqual({ delivered: false, retry: true });
  });

  test("desativa só com muitas falhas E 24 h falhando", () => {
    const now = 10 * WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS;
    expect(shouldAutoDisable({ consecutiveFailures: 10, failingSince: now - WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS }, now)).toBe(true);
    expect(shouldAutoDisable({ consecutiveFailures: 9, failingSince: 0 }, now)).toBe(false);
    expect(shouldAutoDisable({ consecutiveFailures: 50, failingSince: now - 1000 }, now)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Integração
// ---------------------------------------------------------------------------

type Reply = { status: number; headers?: Record<string, string> } | Error;
type Captured = SafeFetchConnectRequest & { url: URL };

function fakeNet(opts: { reply?: (req: Captured, n: number) => Reply; resolveTo?: string } = {}) {
  const calls: Captured[] = [];
  const resolves: string[] = [];
  const deps: SafeFetchDeps = {
    resolve: async (host) => {
      resolves.push(host);
      const ip = opts.resolveTo ?? "93.184.216.34";
      return [{ address: ip, family: ip.includes(":") ? 6 : 4 }];
    },
    connect: async (req) => {
      calls.push(req as Captured);
      const r = opts.reply ? opts.reply(req as Captured, calls.length) : { status: 200 };
      if (r instanceof Error) throw r;
      return {
        status: r.status,
        headers: { "content-type": "text/plain", ...(r.headers ?? {}) },
        body: (async function* () {
          yield new TextEncoder().encode("ok");
        })(),
        cancel: () => {},
      };
    },
  };
  setSafeFetchDepsForTests(deps);
  return { calls, resolves };
}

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

async function seed(t: T, opts: { role?: "admin" | "manager" | "agent"; email?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", opts.email === false ? {} : { email: "dono@acme.com.br", name: "Dono" });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Acme",
      slug: `acme-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId,
      userId,
      name: "Dono",
      role: opts.role ?? "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    } as any);
    return { userId, organizationId, memberId };
  });
}

const as = (t: T, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function legacyWebhook(t: T, organizationId: Id<"organizations">, extra: Record<string, unknown> = {}) {
  return await t.run((ctx) =>
    ctx.db.insert("webhooks", {
      organizationId,
      name: "Zap",
      url: "https://hooks.exemplo.com/in",
      events: ["*"],
      secret: LEGACY_SECRET,
      isActive: true,
      createdAt: Date.now(),
      ...extra,
    } as any)
  );
}

async function deliveries(t: T) {
  return await t.run((ctx) => ctx.db.query("webhookDeliveries").collect());
}

async function emit(t: T, organizationId: Id<"organizations">, event = "lead.created") {
  await t.action(internal.nodeActions.triggerWebhooks, { organizationId, event, payload: { leadId: "l1" } });
}

describe("segredo fora das listagens", () => {
  test("getWebhooks não devolve segredo legado nem cifrado", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const created = await as(t, userId).action(api.webhooks.createWebhookWithSecret, {
      organizationId,
      name: "Novo",
      url: "https://hooks.exemplo.com/novo",
      events: ["lead.created"],
    });
    const list = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    expect(list).toHaveLength(2);
    const raw = JSON.stringify(list);
    expect(raw).not.toContain(LEGACY_SECRET);
    expect(raw).not.toContain(created.secret);
    for (const w of list) {
      expect(w).not.toHaveProperty("secret");
      expect(w).not.toHaveProperty("secretEncrypted");
    }
    expect(list.find((w) => w.name === "Novo")!.secretLast4).toBe(created.secret.slice(-4));
  });

  test("segredo novo: gerado no servidor, guardado cifrado, revelado só por ação explícita (auditada)", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const { webhookId, secret } = await as(t, userId).action(api.webhooks.createWebhookWithSecret, {
      organizationId,
      name: "Novo",
      url: "https://hooks.exemplo.com/novo",
      events: ["*"],
    });
    expect(secret).toMatch(/^whsec_/);
    const doc = await t.run((ctx) => ctx.db.get(webhookId));
    expect(doc!.secret).toBeUndefined();
    expect(doc!.secretEncrypted).toMatch(/^v1:/);
    expect(JSON.stringify(doc)).not.toContain(secret);
    const revealed = await as(t, userId).action(api.webhooks.revealWebhookSecret, { webhookId });
    expect(revealed.secret).toBe(secret);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.some((a) => (a.metadata as any)?.secretRevealed && a.severity === "high")).toBe(true);
  });

  test("createWebhook legado recusa segredo fraco do navegador", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    await expect(
      as(t, userId).mutation(api.webhooks.createWebhook, {
        organizationId,
        name: "X",
        url: "https://hooks.exemplo.com/x",
        events: ["*"],
        secret: "whsec_abc123",
      })
    ).rejects.toThrow(/Atualize a página/);
  });
});

describe("validação no cadastro e na edição", () => {
  test("criar com http ou destino interno: erro PT-BR", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    for (const [url, msg] of [
      ["http://hooks.exemplo.com/x", /https/],
      ["https://169.254.169.254/x", /rede interna/],
      ["https://localhost:8443/x", /não é público/],
    ] as const) {
      await expect(
        as(t, userId).action(api.webhooks.createWebhookWithSecret, { organizationId, name: "X", url, events: ["*"] })
      ).rejects.toThrow(msg);
    }
  });

  test("webhook legado em http: editar o nome funciona; trocar a URL exige https", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId, { url: "http://hooks.exemplo.com/velho" });
    await as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, name: "Renomeado", url: "http://hooks.exemplo.com/velho" });
    const [w] = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    expect(w).toMatchObject({ name: "Renomeado", insecure: true });
    await expect(
      as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, url: "http://outro.exemplo.com/x" })
    ).rejects.toThrow(/https/);
    await expect(
      as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, url: "https://10.1.2.3/x" })
    ).rejects.toThrow(/rede interna/);
  });
});

describe("permissão", () => {
  test("gerente (settings:view) lê a lista sem quebrar, mas não gere", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t, { role: "manager" });
    const webhookId = await legacyWebhook(t, organizationId);
    const list = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    expect(list).toHaveLength(1);
    await expect(as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, name: "X" })).rejects.toThrow(/Permissão/);
    await expect(as(t, userId).action(api.webhooks.revealWebhookSecret, { webhookId })).rejects.toThrow(/Permissão/);
    await expect(as(t, userId).action(api.webhooks.rotateWebhookSecret, { webhookId })).rejects.toThrow(/Permissão/);
    await expect(as(t, userId).mutation(api.webhooks.deleteWebhook, { webhookId })).rejects.toThrow(/Permissão/);
  });

  test("agente (settings:none) recebe lista vazia", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t, { role: "agent" });
    await legacyWebhook(t, organizationId);
    expect(await as(t, userId).query(api.webhooks.getWebhooks, { organizationId })).toEqual([]);
  });

  test("admin sem e-mail não cria webhook", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t, { email: false });
    await expect(
      as(t, userId).action(api.webhooks.createWebhookWithSecret, {
        organizationId,
        name: "X",
        url: "https://hooks.exemplo.com/x",
        events: ["*"],
      })
    ).rejects.toThrow(/conta com e-mail/);
  });
});

describe("entrega", () => {
  test("POST assinado (v1 + legado), corpo com id, sem seguir rede real", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(net.calls).toHaveLength(1);
    const req = net.calls[0];
    expect(req.method).toBe("POST");
    expect(req.address.address).toBe("93.184.216.34");
    const body = req.body!;
    const parsed = JSON.parse(body);
    expect(parsed).toMatchObject({ event: "lead.created", data: { leadId: "l1" } });
    expect(parsed.id).toMatch(/^evt_[0-9a-f]{24}$/);
    const h = req.headers;
    expect(h["X-Webhook-Signature"]).toBe(`sha256=${createHmac("sha256", LEGACY_SECRET).update(body).digest("hex")}`);
    const ts = h["X-HNBCRM-Timestamp"];
    expect(h["X-HNBCRM-Signature"]).toBe(`v1=${createHmac("sha256", LEGACY_SECRET).update(`${ts}.${body}`).digest("hex")}`);
    expect(h["X-HNBCRM-Event-Id"]).toBe(parsed.id);
    expect(h["User-Agent"]).toBe("HNBCRM-Webhooks/1.0");

    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "succeeded", attempt: 1, httpStatus: 200, eventId: parsed.id });
    expect(h["X-HNBCRM-Delivery-Id"]).toBe(d._id);
    const health = await t.run((ctx) => ctx.db.query("webhookDeliveryHealth").first());
    expect(health).toMatchObject({ consecutiveFailures: 0 });
    const state = await t.run((ctx) => ctx.db.query("webhookDeliveryState").first());
    expect(state!.workerRunAt).toBeUndefined();
    expect(state!.workerJobId).toBeUndefined();
  });

  test("DNS que aponta para rede interna: bloqueado, nenhuma conexão", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ resolveTo: "169.254.169.254" });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(0);
    const [d] = await deliveries(t);
    expect(d.status).toBe("failed");
    expect(d.error).toMatch(/rede interna/);
  });

  test("falha: tentativas agendadas com backoff até 6, depois 'failed'", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const start = Date.now();
    const net = fakeNet({ reply: () => ({ status: 503 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
    // Mesmo evento e mesma entrega em todas as tentativas; o carimbo de tempo anda.
    expect(new Set(net.calls.map((c) => c.headers["X-HNBCRM-Event-Id"])).size).toBe(1);
    expect(new Set(net.calls.map((c) => c.headers["X-HNBCRM-Delivery-Id"])).size).toBe(1);
    const stamps = net.calls.map((c) => Number(c.headers["X-HNBCRM-Timestamp"]) * 1000 - Math.floor(start / 1000) * 1000);
    const expected = [0, ...WEBHOOK_RETRY_DELAYS_MS.map((_, i) => WEBHOOK_RETRY_DELAYS_MS.slice(0, i + 1).reduce((a, b) => a + b, 0))];
    stamps.forEach((s, i) => expect(Math.abs(s - expected[i])).toBeLessThan(3000));
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "failed", attempt: 6, httpStatus: 503, error: "HTTP 503" });
  });

  test("webhooks diferentes não se bloqueiam (um lento/caído, outro entrega)", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId, { name: "Caído", url: "https://caido.exemplo.com/x" });
    await legacyWebhook(t, organizationId, { name: "Ok", url: "https://ok.exemplo.com/x" });
    const start = Date.now();
    fakeNet({ reply: (req) => (req.url.hostname === "caido.exemplo.com" ? new Error("queda") : { status: 204 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const ds = await deliveries(t);
    expect(ds).toHaveLength(2);
    const ok = ds.find((d) => d.status === "succeeded")!;
    // Entregou na 1ª tentativa, na hora, sem esperar as 6 tentativas do outro.
    expect(ok).toMatchObject({ attempt: 1, httpStatus: 204 });
    expect(ok.lastAttemptAt! - start).toBeLessThan(1000);
    const bad = ds.find((d) => d.status === "failed")!;
    expect(bad).toMatchObject({ attempt: 6, error: "Falha de conexão." });
  });

  test("webhook desativado depois do enfileiramento: entrega cancelada, sem POST", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const net = fakeNet();
    await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
      organizationId,
      event: "lead.created",
      payload: {},
      eventId: "evt_x",
    });
    await as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, isActive: false });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(0);
    const [d] = await deliveries(t);
    expect(d.status).toBe("canceled");
  });

  test("org sem webhook: enfileirar não grava nada", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const n = await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
      organizationId,
      event: "lead.created",
      payload: {},
      eventId: "evt_x",
    });
    expect(n).toBe(0);
    expect(await t.run((ctx) => ctx.db.query("webhookPayloads").collect())).toEqual([]);
  });

  test("rajada: 30 eventos = 1 worker por webhook, lotes de até 10 em paralelo", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 200 }) });
    for (let i = 0; i < 30; i++) {
      await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
        organizationId,
        event: "message.sent",
        payload: { i },
        eventId: `evt_${i}`,
      });
    }
    const drains = await t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect()).filter(
        (j) => j.name.includes("internalDrain") && j.state.kind === "pending"
      )
    );
    expect(drains).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(30);
    expect((await deliveries(t)).every((d) => d.status === "succeeded")).toBe(true);
  });
});

describe("rotação, teste e reenvio", () => {
  test("rotação: segredo novo assina; o anterior assina junto por 24 h", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const { secret } = await as(t, userId).action(api.webhooks.rotateWebhookSecret, { webhookId });
    expect(secret).not.toBe(LEGACY_SECRET);
    const net = fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const req = net.calls[0];
    const ts = req.headers["X-HNBCRM-Timestamp"];
    const sig = (s: string) => `v1=${createHmac("sha256", s).update(`${ts}.${req.body}`).digest("hex")}`;
    expect(req.headers["X-HNBCRM-Signature"]).toBe(`${sig(secret)},${sig(LEGACY_SECRET)}`);
    expect(req.headers["X-Webhook-Signature"]).toBe(`sha256=${createHmac("sha256", secret).update(req.body!).digest("hex")}`);
    const audits = await t.run((ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.some((a) => (a.metadata as any)?.secretRotated && a.severity === "high")).toBe(true);

    // Passado o período de graça, só a nova.
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const last = net.calls[net.calls.length - 1];
    expect(last.headers["X-HNBCRM-Signature"].split(",")).toHaveLength(1);
  });

  test("Enviar teste: webhook.test fictício, resultado na hora e no histórico", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 500 }) });
    const r = await as(t, userId).action(api.webhookDeliveryNode.sendTestWebhook, { webhookId });
    expect(r).toMatchObject({ ok: false, httpStatus: 500, error: "HTTP 500" });
    expect(JSON.parse(net.calls[0].body!)).toMatchObject({ event: "webhook.test", data: { test: true } });
    const hist = await as(t, userId).query(api.webhookDeliveries.listWebhookDeliveries, { webhookId });
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ event: "webhook.test", status: "failed", isTest: true });
    expect(hist[0]).not.toHaveProperty("body");
    // teste não conta para a desativação automática
    expect(await t.run((ctx) => ctx.db.query("webhookDeliveryHealth").first())).toBeNull();
  });

  test("Reenviar: nova entrega com o mesmo id de evento", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    let fail = true;
    const net = fakeNet({ reply: () => ({ status: fail ? 500 : 200 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [failed] = await deliveries(t);
    expect(failed.status).toBe("failed");
    fail = false;
    await as(t, userId).mutation(api.webhookDeliveries.retryWebhookDelivery, { deliveryId: failed._id });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const all = await deliveries(t);
    const resent = all.find((d) => d.manual)!;
    expect(resent).toMatchObject({ status: "succeeded", eventId: failed.eventId });
    expect(net.calls[net.calls.length - 1].body).toBe(net.calls[0].body);
    const hist = await as(t, userId).query(api.webhookDeliveries.listWebhookDeliveries, { webhookId });
    expect(hist).toHaveLength(2);
  });

  test("Reenviar: corpo completo não vai para webhook que passou a mascarar; corpo mascarado reenvia", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    let fail = true;
    fakeNet({ reply: () => ({ status: fail ? 500 : 200 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [full] = await deliveries(t);
    expect(full.status).toBe("failed");
    expect(((await t.run((ctx) => ctx.db.get(full.payloadId))) as { redacted?: boolean } | null)?.redacted).toBeUndefined();
    // Liga "Mascarar dados pessoais" depois: a entrega antiga (corpo completo) não é reenviada.
    await t.run((ctx) => ctx.db.patch(webhookId, { redactPii: true }));
    await expect(
      as(t, userId).mutation(api.webhookDeliveries.retryWebhookDelivery, { deliveryId: full._id })
    ).rejects.toThrow(/mascara dados pessoais/);
    // Um evento novo já sai mascarado (redacted: true) e esse reenvia.
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const masked = (await deliveries(t)).find((d) => d._id !== full._id)!;
    expect(((await t.run((ctx) => ctx.db.get(masked.payloadId))) as { redacted?: boolean } | null)?.redacted).toBe(true);
    fail = false;
    await as(t, userId).mutation(api.webhookDeliveries.retryWebhookDelivery, { deliveryId: masked._id });
  });
});

describe("desativação automática", () => {
  test("10+ falhas seguidas há 24 h: desativa, avisa o admin e mostra o motivo; reativar limpa", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId, memberId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    await t.run((ctx) =>
      ctx.db.insert("webhookDeliveryHealth", {
        organizationId,
        webhookId,
        consecutiveFailures: 9,
        failingSince: Date.now() - WEBHOOK_AUTO_DISABLE_MIN_FAILING_MS - 1,
      })
    );
    fakeNet({ reply: () => ({ status: 410 }) });
    await emit(t, organizationId);
    await t.finishInProgressScheduledFunctions();
    await t.finishInProgressScheduledFunctions();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const w = await t.run((ctx) => ctx.db.get(webhookId));
    expect(w!.isActive).toBe(false);
    expect(w!.autoDisabledReason).toMatch(/falhas seguidas/);
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes.filter((n) => n.type === "webhook_auto_disabled" && n.memberId === memberId)).toHaveLength(1);
    const [view] = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    expect(view.autoDisabledAt).toBeDefined();

    await as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, isActive: true });
    const [after] = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    expect(after).toMatchObject({ isActive: true, consecutiveFailures: 0 });
    expect(after.autoDisabledAt).toBeUndefined();
  });
});

describe("retenção", () => {
  test("entregas e corpos com mais de 7 dias saem; recentes ficam", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60_000);
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await deliveries(t)).toHaveLength(2);
    await t.mutation(internal.webhookDeliveries.internalPurgeOldDeliveries, {});
    expect(await deliveries(t)).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("webhookPayloads").collect())).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Revisão do PR #289
// ---------------------------------------------------------------------------

async function pendingJobs(t: T, name: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (j) => j.name.includes(name) && j.state.kind === "pending"
    )
  );
}

async function health(t: T) {
  return await t.run((ctx) => ctx.db.query("webhookDeliveryHealth").first());
}

/** Entregas pendentes inseridas direto (sem worker), para testar lotes. */
async function insertPending(t: T, organizationId: Id<"organizations">, webhookId: Id<"webhooks">, n: number) {
  await t.run(async (ctx) => {
    const now = Date.now();
    const payloadId = await ctx.db.insert("webhookPayloads", {
      organizationId,
      eventId: "evt_lote",
      event: "lead.created",
      body: "{}",
      createdAt: now,
    });
    for (let i = 0; i < n; i++) {
      await ctx.db.insert("webhookDeliveries", {
        organizationId,
        webhookId,
        eventId: `evt_${i}`,
        event: "lead.created",
        payloadId,
        status: "pending",
        attempt: 0,
        nextAttemptAt: now + 60 * 60_000,
        createdAt: now,
      });
    }
  });
}

describe("B1: redirecionamento na entrega", () => {
  test("308 de http legado para https: segue com o mesmo POST e avisa para atualizar a URL", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    await legacyWebhook(t, organizationId, { url: "http://hooks.exemplo.com/in" });
    const net = fakeNet({
      reply: (req) =>
        req.url.hostname === "hooks.exemplo.com"
          ? { status: 308, headers: { location: "https://novo.exemplo.com/in?k=segredo" } }
          : { status: 200 },
    });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(2);
    const [first, hop] = net.calls;
    expect(hop.url.protocol).toBe("https:");
    expect(hop.method).toBe("POST");
    expect(hop.body).toBe(first.body);
    expect(hop.headers["X-HNBCRM-Signature"]).toBe(first.headers["X-HNBCRM-Signature"]);
    expect(hop.headers["X-Webhook-Signature"]).toBe(first.headers["X-Webhook-Signature"]);
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "succeeded", attempt: 1 });
    const [view] = await as(t, userId).query(api.webhooks.getWebhooks, { organizationId });
    // Só a origin (sem caminho nem query, que podem carregar segredo).
    expect(view.redirectOrigin).toBe("https://novo.exemplo.com");
  });

  test("307 para IP interno: recusado, sem conexão no destino", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 307, headers: { location: "https://10.0.0.7/x" } }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls.every((c) => c.url.hostname === "hooks.exemplo.com")).toBe(true);
    const [d] = await deliveries(t);
    expect(d.status).toBe("failed");
    expect(d.error).toMatch(/rede interna/);
  });

  test("302: não segue, conta como entregue (o POST chegou) e não repete", async () => {
    // Regra da entrega pelo safeFetch (main, 12/2026): Google Apps Script roda o
    // doPost e responde 302; repetir faria o receptor processar o evento de novo.
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 302, headers: { location: "https://outro.exemplo.com/x" } }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(1);
    expect(net.resolves.every((h) => h === "hooks.exemplo.com")).toBe(true);
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "succeeded", attempt: 1, httpStatus: 302 });
  });

  test("301: não segue, fica como não entregue com 'atualize a URL' e não repete", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 301, headers: { location: "https://outro.exemplo.com/x" } }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(1);
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "failed", attempt: 1 });
    expect(d.error).toBe("Redirecionamento 301: atualize a URL para o destino final.");
  });

  test("salto para http: recusado (nunca rebaixa)", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 307, headers: { location: "http://hooks.exemplo.com/plain" } }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls.every((c) => c.url.protocol === "https:")).toBe(true);
    const [d] = await deliveries(t);
    expect(d.status).toBe("failed");
    expect(d.error).toMatch(/http recusado/);
  });

  test(`mais de ${WEBHOOK_MAX_REDIRECTS} saltos: falha`, async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    let n = 0;
    const net = fakeNet({ reply: () => ({ status: 308, headers: { location: `https://hop${++n}.exemplo.com/x` } }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // Original + 3 saltos, e o 4º é recusado. Sem nova tentativa: cada salto já recebeu o POST.
    expect(net.calls).toHaveLength(1 + WEBHOOK_MAX_REDIRECTS);
    const [d] = await deliveries(t);
    expect(d.error).toMatch(/Redirecionamentos demais/);
  });
});

describe("B2: tempo limite de 30 s", () => {
  test("cada tentativa tem 30 s, segue 307/308, e um ciclo cabe no limite da action", () => {
    const o = webhookFetchOptions({ url: "https://hooks.exemplo.com/in", body: "{}", headers: {} });
    expect(WEBHOOK_TIMEOUT_MS).toBe(30_000);
    expect(o).toMatchObject({
      timeoutMs: 30_000,
      method: "POST",
      followPostRedirects: true,
      maxRedirects: WEBHOOK_MAX_REDIRECTS,
      allowHttp: false,
    });
    expect(webhookFetchOptions({ url: "http://hooks.exemplo.com/in", body: "{}", headers: {} }).allowHttp).toBe(true);
    // Pior caso: orçamento do laço + 1 lote (10 POSTs em paralelo = 1 tempo limite) < 10 min da action.
    expect(WEBHOOK_DRAIN_BUDGET_MS + WEBHOOK_TIMEOUT_MS).toBeLessThan(10 * 60_000 - 4 * 60_000);
  });
});

describe("worker: agendamento e contenção", () => {
  test("reagendar para mais cedo cancela o job anterior (workerJobId)", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    // Worker agendado para daqui a 1 h (ex.: só havia uma nova tentativa pendente).
    await t.run(async (ctx) => {
      const id = await ctx.db.insert("webhookDeliveryState", { organizationId, webhookId, workerSeq: 0 });
      const state = (await ctx.db.get(id))!;
      await scheduleWorker(ctx, state, Date.now() + 60 * 60_000, Date.now());
    });
    const [later] = await pendingJobs(t, "internalDrain");
    // Evento novo, vencido agora: o worker é trazido para agora e o de 1 h é cancelado.
    await t.mutation(internal.webhookTrigger.internalEnqueueEvent, { organizationId, event: "lead.created", payload: {} });
    const pending = await pendingJobs(t, "internalDrain");
    expect(pending).toHaveLength(1);
    expect(pending[0]._id).not.toBe(later._id);
    const canceled = await t.run((ctx) => ctx.db.system.get(later._id));
    expect(canceled!.state.kind).toBe("canceled");
    const state = await t.run((ctx) => getDeliveryState(ctx as never, webhookId));
    expect(state!.workerJobId).toBe(pending[0]._id);
  });

  test("rajada não regrava o estado de agendamento a cada evento", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    await t.mutation(internal.webhookTrigger.internalEnqueueEvent, { organizationId, event: "a", payload: {} });
    const before = await t.run((ctx) => ctx.db.query("webhookDeliveryState").first());
    for (let i = 0; i < 5; i++) {
      await t.mutation(internal.webhookTrigger.internalEnqueueEvent, { organizationId, event: "a", payload: { i } });
    }
    const after = await t.run((ctx) => ctx.db.query("webhookDeliveryState").first());
    expect(after!.workerSeq).toBe(before!.workerSeq);
    expect(after!.workerJobId).toBe(before!.workerJobId);
  });

  test("claim: entrega com tentativas esgotadas (lease vencido) vira 'failed' sem novo POST", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const net = fakeNet();
    await insertPending(t, organizationId, webhookId, 1);
    await t.run(async (ctx) => {
      const d = (await ctx.db.query("webhookDeliveries").first())!;
      await ctx.db.patch(d._id, { attempt: WEBHOOK_MAX_ATTEMPTS, nextAttemptAt: Date.now() - 1 });
      await ctx.db.insert("webhookDeliveryState", { organizationId, webhookId, workerSeq: 1 });
    });
    const claim = await t.mutation(internal.webhookDeliveries.internalClaim, { webhookId, seq: 1 });
    expect(claim!.items).toHaveLength(0);
    const [d] = await deliveries(t);
    expect(d.status).toBe("failed");
    expect(net.calls).toHaveLength(0);
  });

  test("segredo vazio: falha clara, sem POST", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId, { secret: "" });
    const net = fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(0);
    const [d] = await deliveries(t);
    expect(d.status).toBe("failed");
    expect(d.error).toMatch(/Segredo do webhook vazio/);
  });

  test("worker morre: lease vence, o sweep reagenda e entrega uma vez só", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const net = fakeNet();
    await t.mutation(internal.webhookTrigger.internalEnqueueEvent, { organizationId, event: "lead.created", payload: {} });
    const [job] = await pendingJobs(t, "internalDrain");
    const seq = (await t.run((ctx) => ctx.db.query("webhookDeliveryState").first()))!.workerSeq;
    // O worker "pega" o lote e morre antes de enviar/registrar.
    const claim = await t.mutation(internal.webhookDeliveries.internalClaim, { webhookId, seq });
    expect(claim!.items).toHaveLength(1);
    await t.run((ctx) => ctx.scheduler.cancel(job._id));
    vi.setSystemTime(Date.now() + Math.max(WEBHOOK_LEASE_MS, WEBHOOK_WORKER_STALE_MS) + 60_000);
    expect(await t.mutation(internal.webhookDeliveries.internalSweepStaleWorkers, {})).toBe(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(1);
    // O resultado atrasado do worker morto (attempt 1, seq antigo) não muda nada.
    await t.mutation(internal.webhookDeliveries.internalRecordResults, {
      webhookId,
      seq,
      results: [{ deliveryId: claim!.items[0].deliveryId, attempt: 1, ok: false, durationMs: 1, error: "x" }],
    });
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "succeeded", attempt: 2 });
  });
});

describe("falhas e saúde", () => {
  test("HTTP 410: 'failed' na hora, sem novas tentativas, e conta para a desativação", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 410 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(1);
    const [d] = await deliveries(t);
    expect(d).toMatchObject({ status: "failed", attempt: 1, httpStatus: 410 });
    expect(await health(t)).toMatchObject({ consecutiveFailures: 1 });
  });

  test("HTTP 404 continua falha comum (com novas tentativas)", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    const net = fakeNet({ reply: () => ({ status: 404 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(net.calls).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
  });

  test("um 2xx zera a sequência de falhas", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    await t.run((ctx) =>
      ctx.db.insert("webhookDeliveryHealth", {
        organizationId,
        webhookId,
        consecutiveFailures: 7,
        failingSince: Date.now() - 60 * 60_000,
      })
    );
    fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const h = await health(t);
    expect(h).toMatchObject({ consecutiveFailures: 0 });
    expect(h!.failingSince).toBeUndefined();
    expect(h!.lastSuccessAt).toBeDefined();
  });
});

describe("desativar com muitas pendências", () => {
  test("cancela em lotes de 200 por mutation que se reagenda (sem passar pela action)", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    await insertPending(t, organizationId, webhookId, 450);
    await as(t, userId).mutation(api.webhooks.updateWebhook, { webhookId, isActive: false });
    let ds = await deliveries(t);
    expect(ds.filter((d) => d.status === "canceled")).toHaveLength(200);
    expect(await pendingJobs(t, "internalCancelPending")).toHaveLength(1);
    const net = fakeNet();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    ds = await deliveries(t);
    expect(ds.every((d) => d.status === "canceled")).toBe(true);
    expect(net.calls).toHaveLength(0);
  });
});

describe("retenção × reenviar", () => {
  test("corpo com entrega pendente não é apagado; entrega pendente também não", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    await insertPending(t, organizationId, webhookId, 1);
    vi.setSystemTime(Date.now() + WEBHOOK_DELIVERY_RETENTION_MS + 60_000);
    await t.mutation(internal.webhookDeliveries.internalPurgeOldDeliveries, {});
    expect(await deliveries(t)).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("webhookPayloads").collect())).toHaveLength(1);
  });

  test("Reenviar recusa evento expirado com mensagem clara", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    await legacyWebhook(t, organizationId);
    fakeNet({ reply: () => ({ status: 410 }) });
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [failed] = await deliveries(t);
    // Webhook reativado (410 não desativa sozinho), mas o evento passou da retenção.
    vi.setSystemTime(Date.now() + WEBHOOK_DELIVERY_RETENTION_MS);
    await expect(
      as(t, userId).mutation(api.webhookDeliveries.retryWebhookDelivery, { deliveryId: failed._id })
    ).rejects.toThrow(/expirou/);
  });
});

describe("isolamento entre orgs", () => {
  test("Reenviar, Enviar teste e Entregas com id de outra org: recusado / vazio", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t);
    const b = await seed(t);
    const webhookId = await legacyWebhook(t, a.organizationId);
    const net = fakeNet({ reply: () => ({ status: 410 }) });
    await emit(t, a.organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [d] = await deliveries(t);
    const callsBefore = net.calls.length;
    await expect(
      as(t, b.userId).mutation(api.webhookDeliveries.retryWebhookDelivery, { deliveryId: d._id })
    ).rejects.toThrow();
    await expect(as(t, b.userId).action(api.webhookDeliveryNode.sendTestWebhook, { webhookId })).rejects.toThrow();
    expect(await as(t, b.userId).query(api.webhookDeliveries.listWebhookDeliveries, { webhookId })).toEqual([]);
    expect(net.calls).toHaveLength(callsBefore);
    expect(await deliveries(t)).toHaveLength(1);
  });
});

describe("URL por permissão", () => {
  test("quem só vê recebe a origin; quem gere recebe a URL completa", async () => {
    const t = convexTest(schema, modules);
    const admin = await seed(t);
    const manager = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "gerente@acme.com.br" });
      await ctx.db.insert("teamMembers", {
        organizationId: admin.organizationId,
        userId,
        name: "Gerente",
        role: "manager",
        type: "human",
        status: "active",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as any);
      return userId;
    });
    await legacyWebhook(t, admin.organizationId, { url: "https://hooks.exemplo.com/in/token-secreto?k=1" });
    const [full] = await as(t, admin.userId).query(api.webhooks.getWebhooks, { organizationId: admin.organizationId });
    expect(full).toMatchObject({ url: "https://hooks.exemplo.com/in/token-secreto?k=1", urlIsOrigin: false });
    const [masked] = await as(t, manager).query(api.webhooks.getWebhooks, { organizationId: admin.organizationId });
    expect(masked).toMatchObject({ url: "https://hooks.exemplo.com", urlIsOrigin: true });
    expect(JSON.stringify(masked)).not.toContain("token-secreto");
  });
});

describe("chave do servidor ausente", () => {
  test("criar/revelar: mensagem 'configuração do servidor incompleta', sem vazar nada", async () => {
    const t = convexTest(schema, modules);
    const { userId, organizationId } = await seed(t);
    const { webhookId } = await as(t, userId).action(api.webhooks.createWebhookWithSecret, {
      organizationId,
      name: "Novo",
      url: "https://hooks.exemplo.com/novo",
      events: ["*"],
    });
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      as(t, userId).action(api.webhooks.createWebhookWithSecret, {
        organizationId,
        name: "Outro",
        url: "https://hooks.exemplo.com/outro",
        events: ["*"],
      })
    ).rejects.toThrow(/Configuração do servidor incompleta; fale com o suporte/);
    await expect(as(t, userId).action(api.webhooks.revealWebhookSecret, { webhookId })).rejects.toThrow(
      /Configuração do servidor incompleta/
    );
    expect(errors.mock.calls.flat().join(" ")).toMatch(/CHANNEL_ENCRYPTION_KEY não configurada/);
    errors.mockRestore();
  });
});

describe("op internalEncryptLegacyWebhookSecrets", () => {
  test("dryRun (padrão) só conta; de verdade cifra sem mudar a assinatura; nunca devolve segredo", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    const dry = await t.action(internal.opsWebhookSecrets.internalEncryptLegacyWebhookSecrets, {});
    expect(dry).toMatchObject({ dryRun: true, legacy: 1, encrypted: 0, isDone: true });
    expect(JSON.stringify(dry)).not.toContain(LEGACY_SECRET);
    expect((await t.run((ctx) => ctx.db.get(webhookId)))!.secret).toBe(LEGACY_SECRET);

    const real = await t.action(internal.opsWebhookSecrets.internalEncryptLegacyWebhookSecrets, { dryRun: false });
    expect(real).toMatchObject({ dryRun: false, legacy: 1, encrypted: 1 });
    expect(JSON.stringify(real)).not.toContain(LEGACY_SECRET);
    const doc = (await t.run((ctx) => ctx.db.get(webhookId)))!;
    expect(doc.secret).toBeUndefined();
    expect(doc.secretEncrypted).toMatch(/^v1:/);

    // Mesma assinatura legada de antes (o receptor não percebe nada).
    const net = fakeNet();
    await emit(t, organizationId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const req = net.calls[0];
    expect(req.headers["X-Webhook-Signature"]).toBe(
      `sha256=${createHmac("sha256", LEGACY_SECRET).update(req.body!).digest("hex")}`
    );
  });

  test("sem CHANNEL_ENCRYPTION_KEY: não cifra e avisa", async () => {
    const t = convexTest(schema, modules);
    const { organizationId } = await seed(t);
    const webhookId = await legacyWebhook(t, organizationId);
    vi.stubEnv("CHANNEL_ENCRYPTION_KEY", "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await t.action(internal.opsWebhookSecrets.internalEncryptLegacyWebhookSecrets, { dryRun: false });
    expect(r).toMatchObject({ encrypted: 0, error: "Configuração do servidor incompleta; fale com o suporte." });
    expect((await t.run((ctx) => ctx.db.get(webhookId)))!.secret).toBe(LEGACY_SECRET);
    errors.mockRestore();
  });
});
