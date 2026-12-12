/// <reference types="vite/client" />
/**
 * Gate de webhooks (perf Convex I/O, onda 2): `scheduleWebhookEvent` só agenda
 * `webhookTrigger.internalEnqueueEvent` quando a org tem um webhook ATIVO inscrito no
 * evento (ou em "*"). Org sem webhook = 0 jobs.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { scheduleWebhookEvent, webhookMatches, WEBHOOK_SCAN_LIMIT } from "./lib/webhookDispatch";
import type { WebhookEventName } from "./lib/webhookEvents";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

type T = ReturnType<typeof convexTest>;

// Relógio falso: o job agendado (runAfter 0) nunca roda sozinho nem escreve
// depois que o teste acabou.
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function seedOrg(t: T): Promise<Id<"organizations">> {
  return await t.run(async (ctx) =>
    ctx.db.insert("organizations", {
      name: "Org",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  );
}

async function addWebhook(
  t: T,
  organizationId: Id<"organizations">,
  events: string[],
  isActive = true
) {
  await t.run(async (ctx) => {
    await ctx.db.insert("webhooks", {
      organizationId,
      name: "Hook",
      url: "https://example.test/hook",
      events,
      secret: "segredo-de-teste",
      isActive,
      createdAt: Date.now(),
    });
  });
}

async function emit(t: T, organizationId: Id<"organizations">, event: WebhookEventName) {
  return await t.run(async (ctx) =>
    scheduleWebhookEvent(ctx, { organizationId, event, payload: { x: 1 } })
  );
}

async function webhookJobs(t: T) {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return jobs.filter((j) => j.name.includes("internalEnqueueEvent"));
  });
}

describe("webhookMatches", () => {
  test("ativo + evento exato ou '*'", () => {
    expect(webhookMatches({ isActive: true, events: ["lead.created"] }, "lead.created")).toBe(true);
    expect(webhookMatches({ isActive: true, events: ["*"] }, "lead.updated")).toBe(true);
    expect(webhookMatches({ isActive: true, events: ["lead.created"] }, "lead.updated")).toBe(false);
    expect(webhookMatches({ isActive: false, events: ["*"] }, "lead.created")).toBe(false);
    // prefixo não é curinga
    expect(webhookMatches({ isActive: true, events: ["lead.*"] }, "lead.created")).toBe(false);
  });
});

describe("scheduleWebhookEvent", () => {
  test("org sem webhook → nenhum job", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    expect(await emit(t, org, "lead.created")).toBe(false);
    expect(await webhookJobs(t)).toHaveLength(0);
  });

  test("webhook inativo → nenhum job", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["*"], false);
    expect(await emit(t, org, "lead.created")).toBe(false);
    expect(await webhookJobs(t)).toHaveLength(0);
  });

  test("webhook de outro evento → nenhum job", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["lead.created"]);
    expect(await emit(t, org, "lead.updated")).toBe(false);
    expect(await webhookJobs(t)).toHaveLength(0);
  });

  test("webhook de OUTRA org não conta", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const other = await seedOrg(t);
    await addWebhook(t, other, ["*"]);
    expect(await emit(t, org, "lead.created")).toBe(false);
    expect(await webhookJobs(t)).toHaveLength(0);
  });

  test("'*' → 1 job com os args intactos", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["*"]);
    expect(await emit(t, org, "lead.created")).toBe(true);
    const jobs = await webhookJobs(t);
    expect(jobs).toHaveLength(1);
    // `eventId` nasce na porta (o mesmo do feed); o resto chega intacto.
    const { eventId, ...rest } = jobs[0].args[0] as { eventId: string };
    expect(rest).toEqual({ organizationId: org, event: "lead.created", payload: { x: 1 } });
    expect(eventId).toMatch(/^evt_[0-9a-z]+_[0-9a-z]{12}$/);
  });

  test("evento exato → 1 job; vários webhooks casando continuam sendo 1 job", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["lead.created"]);
    await addWebhook(t, org, ["*"]);
    expect(await emit(t, org, "lead.created")).toBe(true);
    expect(await webhookJobs(t)).toHaveLength(1);
  });

  test(`teto: lê até ${WEBHOOK_SCAN_LIMIT} webhooks (o mesmo do enfileiramento) — além disso o evento cai`, async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    // WEBHOOK_SCAN_LIMIT inativos ANTES do único que casa: fica fora da janela,
    // exatamente como no enfileiramento, que também o perderia.
    await t.run(async (ctx) => {
      for (let i = 0; i < WEBHOOK_SCAN_LIMIT; i++) {
        await ctx.db.insert("webhooks", {
          organizationId: org, name: `h${i}`, url: "https://example.test", events: ["x"],
          secret: "s", isActive: false, createdAt: Date.now(),
        });
      }
    });
    await addWebhook(t, org, ["*"]);
    expect(await emit(t, org, "lead.created")).toBe(false);
    const enqueued = await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
      organizationId: org,
      event: "lead.created",
      payload: {},
    });
    expect(enqueued).toBe(0);
  });

  test("o enfileiramento cria entrega só para os que casam (mesmo predicado), com eventId gerado", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["lead.created"]);
    await addWebhook(t, org, ["lead.updated"]);
    await addWebhook(t, org, ["*"], false);
    const enqueued = await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
      organizationId: org,
      event: "lead.created",
      payload: { x: 1 },
    });
    expect(enqueued).toBe(1);
    const deliveries = await t.run(async (ctx) => ctx.db.query("webhookDeliveries").collect());
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].eventId).toMatch(/^evt_[0-9a-f]{24}$/);
    const payload = await t.run(async (ctx) => ctx.db.get(deliveries[0].payloadId));
    expect(JSON.parse(payload!.body)).toMatchObject({ id: deliveries[0].eventId, event: "lead.created", data: { x: 1 } });
  });

  test("eventId explícito é preservado (shim legado nodeActions.triggerWebhooks)", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["*"]);
    await t.mutation(internal.webhookTrigger.internalEnqueueEvent, {
      organizationId: org,
      event: "lead.created",
      payload: {},
      eventId: "evt_fixo",
    });
    const d = await t.run(async (ctx) => ctx.db.query("webhookDeliveries").first());
    expect(d!.eventId).toBe("evt_fixo");
  });
});

describe("memo por transação", () => {
  test("3 eventos na mesma org/transação leem `webhooks` uma vez só", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    await addWebhook(t, org, ["*"]);
    const queried = await t.run(async (ctx) => {
      const spy = vi.spyOn(ctx.db, "query");
      for (const event of ["lead.created", "lead.updated", "message.received"] as const) {
        expect(await scheduleWebhookEvent(ctx, { organizationId: org, event, payload: {} })).toBe(true);
      }
      const calls = spy.mock.calls.filter(([table]) => table === "webhooks").length;
      spy.mockRestore();
      return calls;
    });
    expect(queried).toBe(1);
    expect(await webhookJobs(t)).toHaveLength(3);
  });

  test("o memo não atravessa transações nem orgs", async () => {
    const t = convexTest(schema, modules);
    const org = await seedOrg(t);
    const other = await seedOrg(t);
    await addWebhook(t, other, ["*"]);
    // 1ª transação: org sem webhook
    expect(await emit(t, org, "lead.created")).toBe(false);
    // na mesma transação, a OUTRA org tem a própria leitura
    await t.run(async (ctx) => {
      expect(await scheduleWebhookEvent(ctx, { organizationId: org, event: "lead.created", payload: {} })).toBe(false);
      expect(await scheduleWebhookEvent(ctx, { organizationId: other, event: "lead.created", payload: {} })).toBe(true);
    });
    // webhook criado depois: a transação seguinte enxerga
    await addWebhook(t, org, ["*"]);
    expect(await emit(t, org, "lead.created")).toBe(true);
  });
});
