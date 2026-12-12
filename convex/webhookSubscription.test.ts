/// <reference types="vite/client" />
/**
 * Inscrição de webhook × catálogo (frente M): nome desconhecido NOVO é recusado com sugestão, o que a inscrição já
 * tinha continua salvo; `redactPii` nasce ligado em webhook novo (os antigos ficam como estão) e a entrega mascara os
 * `piiFields` antes de assinar, com o id do evento no cabeçalho `X-HNBCRM-Event-Id`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { createHmac } from "node:crypto";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function seed() {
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
    return { organizationId, userId };
  });
  return { t, asAdmin: t.withIdentity({ subject: `${ids.userId}|s1` }), ...ids };
}

const base = { name: "Hook", url: "https://example.test/hook", secret: "segredo" };

describe("validação dos nomes na inscrição", () => {
  test("nome desconhecido em webhook novo é recusado com a sugestão mais próxima", async () => {
    const { t, asAdmin, organizationId } = await seed();
    await expect(
      asAdmin.mutation(api.webhooks.createWebhook, { organizationId, ...base, events: ["lead.created", "campaign.cancelled"] })
    ).rejects.toThrow(/você quis dizer "campaign.canceled"/);
    expect(await t.run(async (ctx) => ctx.db.query("webhooks").collect())).toHaveLength(0);
  });

  test("webhook novo nasce com redactPii ligado; o nome inválido antigo continua salvo ao editar", async () => {
    const { t, asAdmin, organizationId } = await seed();
    const webhookId = await asAdmin.mutation(api.webhooks.createWebhook, { organizationId, ...base, events: ["*"] });
    expect((await t.run(async (ctx) => ctx.db.get(webhookId)))?.redactPii).toBe(true);

    // Webhook antigo (antes do catálogo) com nome que nunca existiu e sem redactPii.
    const legacyId = await t.run(async (ctx) =>
      ctx.db.insert("webhooks", { organizationId, ...base, events: ["contact.criado"], isActive: true, createdAt: Date.now() })
    );
    await asAdmin.mutation(api.webhooks.updateWebhook, { webhookId: legacyId, events: ["contact.criado", "lead.created"] });
    await expect(
      asAdmin.mutation(api.webhooks.updateWebhook, { webhookId: legacyId, events: ["contact.criado", "lead.criado"] })
    ).rejects.toThrow(/lead.criado/);
    const legacy = await t.run(async (ctx) => ctx.db.get(legacyId));
    expect(legacy?.events).toEqual(["contact.criado", "lead.created"]);
    expect(legacy?.redactPii).toBeUndefined();
  });
});

describe("entrega com redactPii", () => {
  async function deliver(redactPii: boolean | undefined) {
    const { t, organizationId } = await seed();
    await t.run(async (ctx) =>
      ctx.db.insert("webhooks", { organizationId, ...base, events: ["contact.opted_out"], isActive: true, createdAt: Date.now(), ...(redactPii === undefined ? {} : { redactPii }) })
    );
    const calls: { headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      calls.push({ headers: init.headers, body: init.body });
      return new Response("ok", { status: 200 });
    });
    await t.action(internal.nodeActions.triggerWebhooks, {
      organizationId,
      event: "contact.opted_out",
      payload: { phone: "5581999992929", source: "manual" },
      eventId: "evt_test_1",
    });
    expect(calls).toHaveLength(1);
    return calls[0];
  }

  test("redactPii ligado: telefone mascarado no corpo, assinatura sobre o corpo mascarado, id no cabeçalho", async () => {
    const call = await deliver(true);
    const body = JSON.parse(call.body);
    expect(body.data).toEqual({ phone: "•••••••••2929", source: "manual" });
    expect(call.headers["X-HNBCRM-Event-Id"]).toBe("evt_test_1");
    expect(call.headers["X-Webhook-Signature"]).toBe(`sha256=${createHmac("sha256", "segredo").update(call.body).digest("hex")}`);
  });

  test("webhook antigo (sem redactPii) segue recebendo o payload de antes", async () => {
    const call = await deliver(undefined);
    expect(JSON.parse(call.body).data.phone).toBe("5581999992929");
  });
});
