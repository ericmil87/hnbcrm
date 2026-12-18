/// <reference types="vite/client" />
/**
 * Webhook de saída com destino seguro: a URL é validada ao criar/editar
 * (só https público) e a entrega sai pelo `safeFetch` (POST com corpo e
 * assinatura, IP resolvido validado). Desde a junção com a fila de entregas
 * (`webhookDeliveries` + `webhookDeliveryNode.internalDrain`), o veredito de
 * cada tentativa vem de `classifyDeliveryFailure`: 302/303 = entregue, 301 =
 * não entregue (POST nunca segue redirect), prazo estourado e destino recusado
 * (http, rede interna) não se repetem; 5xx repete pelo backoff da fila. POST
 * que recebe redirect no núcleo: ver `lib/safeFetch.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { SafeFetchConnectRequest, SafeFetchRawResponse } from "./lib/safeFetch";
import { setSafeFetchDepsForTests } from "./lib/safeFetchNode";
import { WEBHOOK_MAX_ATTEMPTS } from "./lib/webhookDelivery";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
// Segredo legado de teste (o `createWebhook` legado exige 32+ caracteres).
const FAKE_SECRET = "fake-hmac-secret-webhook-0123456789";

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  setSafeFetchDepsForTests(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Webhook",
      slug: `org-webhook-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const adminUserId = await ctx.db.insert("users", { email: "admin@empresa-teste.com.br" });
    await ctx.db.insert("teamMembers", {
      organizationId,
      userId: adminUserId,
      name: "Admin",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, adminUserId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const admin = (s: Seed) => t.withIdentity({ subject: `${s.adminUserId}|s1` });

async function insertWebhook(s: Seed, url: string) {
  return await t.run((ctx) =>
    ctx.db.insert("webhooks", {
      organizationId: s.organizationId,
      name: "Receptor",
      url,
      events: ["*"],
      secret: FAKE_SECRET,
      isActive: true,
      createdAt: Date.now(),
    })
  );
}

/** Enfileira um evento e drena a fila (worker + novas tentativas). */
async function emitAndDrain(s: Seed, payload: Record<string, unknown> = {}) {
  await t.action(internal.nodeActions.triggerWebhooks, { organizationId: s.organizationId, event: "lead.created", payload });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function onlyDelivery() {
  const rows = await t.run((ctx) => ctx.db.query("webhookDeliveries").collect());
  expect(rows).toHaveLength(1);
  return rows[0];
}

describe("URL do webhook ao criar e editar", () => {
  test("createWebhook recusa http e destino interno; aceita https público", async () => {
    const s = await seed();
    const base = { organizationId: s.organizationId, name: "W", events: ["*"], secret: FAKE_SECRET };
    await expect(admin(s).mutation(api.webhooks.createWebhook, { ...base, url: "http://exemplo.com/h" })).rejects.toThrow(
      /URL do webhook/
    );
    await expect(
      admin(s).mutation(api.webhooks.createWebhook, { ...base, url: "https://169.254.169.254/latest" })
    ).rejects.toThrow(/rede interna/);
    await expect(admin(s).mutation(api.webhooks.createWebhook, { ...base, url: "https://localhost/h" })).rejects.toThrow(
      /não é público/
    );
    const id = await admin(s).mutation(api.webhooks.createWebhook, { ...base, url: "https://hooks.exemplo.com.br/h" });
    expect(id).toBeTruthy();
  });

  test("updateWebhook recusa URL interna e mantém a anterior", async () => {
    const s = await seed();
    const webhookId = await insertWebhook(s, "https://hooks.exemplo.com.br/h");
    await expect(
      admin(s).mutation(api.webhooks.updateWebhook, { webhookId, url: "https://10.0.0.5/h" })
    ).rejects.toThrow(/rede interna/);
    const doc = await t.run((ctx) => ctx.db.get(webhookId));
    expect(doc?.url).toBe("https://hooks.exemplo.com.br/h");
    // Editar só o nome de um webhook antigo (URL fora da regra) continua possível.
    const legacy = await insertWebhook(s, "http://antigo.exemplo.com/h");
    await admin(s).mutation(api.webhooks.updateWebhook, { webhookId: legacy, name: "Novo nome" });
    expect((await t.run((ctx) => ctx.db.get(legacy)))?.name).toBe("Novo nome");
  });
});

describe("entrega pelo safeFetch (fila)", () => {
  function fakeNet(status = 200, resolveTo = "93.184.216.34") {
    const connects: SafeFetchConnectRequest[] = [];
    setSafeFetchDepsForTests({
      resolve: async () => [{ address: resolveTo, family: 4 }],
      connect: async (req): Promise<SafeFetchRawResponse> => {
        connects.push(req);
        return {
          status,
          headers: {},
          body: (async function* () {})(),
          cancel: () => {},
        };
      },
    });
    return connects;
  }

  test("POST com corpo, assinatura e evento, no IP validado", async () => {
    const s = await seed();
    await insertWebhook(s, "https://hooks.exemplo.com.br/h");
    const connects = fakeNet();
    await emitAndDrain(s, { leadId: "x" });
    expect(connects).toHaveLength(1);
    const req = connects[0];
    expect(req.method).toBe("POST");
    expect(req.address.address).toBe("93.184.216.34");
    expect(req.headers["X-Webhook-Event"]).toBe("lead.created");
    expect(req.headers["X-Webhook-Signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(JSON.parse(req.body ?? "{}")).toMatchObject({ event: "lead.created", data: { leadId: "x" } });
    expect((await onlyDelivery()).status).toBe("succeeded");
  });

  test("302/303 no POST conta como entregue e não é repetido", async () => {
    for (const status of [302, 303]) {
      const s = await seed();
      await insertWebhook(s, "https://script.exemplo.com/exec");
      const connects = fakeNet(status);
      await emitAndDrain(s);
      expect(connects).toHaveLength(1);
      expect(await onlyDelivery()).toMatchObject({ status: "succeeded", httpStatus: status });
      t = convexTest(schema, modules);
    }
  });

  test("301/307/308 não é seguido nem repetido, e fica como não entregue", async () => {
    for (const status of [301, 307, 308]) {
      const s = await seed();
      await insertWebhook(s, "https://canonico.exemplo.com/h");
      const connects = fakeNet(status);
      await emitAndDrain(s);
      expect(connects).toHaveLength(1);
      const d = await onlyDelivery();
      expect(d).toMatchObject({ status: "failed", attempt: 1, httpStatus: status });
      expect(d.error).toMatch(new RegExp(`Redirecionamento ${status}`));
      t = convexTest(schema, modules);
    }
  });

  test("destino http antigo não sai e não é repetido", async () => {
    const s = await seed();
    await insertWebhook(s, "http://antigo.exemplo.com/h");
    const connects = fakeNet();
    await emitAndDrain(s);
    expect(connects).toHaveLength(0);
    const d = await onlyDelivery();
    expect(d).toMatchObject({ status: "failed", attempt: 1 });
    expect(d.error).toMatch(/https:\/\//);
    // O erro do histórico nunca repete a URL.
    expect(d.error).not.toMatch(/antigo\.exemplo/);
  });

  test("5xx continua sendo repetido (backoff da fila)", async () => {
    const s = await seed();
    await insertWebhook(s, "https://fora.exemplo.com/h");
    const connects = fakeNet(503);
    await emitAndDrain(s);
    expect(connects).toHaveLength(WEBHOOK_MAX_ATTEMPTS);
    expect(await onlyDelivery()).toMatchObject({ status: "failed", attempt: WEBHOOK_MAX_ATTEMPTS, httpStatus: 503 });
  });

  test("prazo estourado não é repetido", async () => {
    const s = await seed();
    await insertWebhook(s, "https://lento.exemplo.com/h");
    let calls = 0;
    setSafeFetchDepsForTests({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      connect: async (): Promise<SafeFetchRawResponse> => {
        calls++;
        const e = new Error("timeout");
        e.name = "TimeoutError";
        throw e;
      },
    });
    await emitAndDrain(s);
    expect(calls).toBe(1);
    expect(await onlyDelivery()).toMatchObject({ status: "failed", attempt: 1, error: "Sem resposta em 30 s." });
  });

  test("nome público que resolve para IP interno não recebe a requisição nem é repetido", async () => {
    const s = await seed();
    await insertWebhook(s, "https://rebind.exemplo.com/h");
    const connects = fakeNet(200, "10.0.0.7");
    await emitAndDrain(s);
    expect(connects).toHaveLength(0);
    expect(await onlyDelivery()).toMatchObject({ status: "failed", attempt: 1 });
  });

  test("destino interno salvo antes da regra: não sai e não é repetido", async () => {
    const s = await seed();
    await insertWebhook(s, "https://127.0.0.1/h");
    const connects = fakeNet();
    await emitAndDrain(s);
    expect(connects).toHaveLength(0);
    expect(await onlyDelivery()).toMatchObject({ status: "failed", attempt: 1 });
  });
});
