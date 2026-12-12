"use node";
/**
 * Rede dos webhooks de saída. Todo POST sai por `safeFetch`
 * (`lib/safeFetchNode.ts`): IP validado depois do DNS e conexão no IP
 * validado, sem seguir redirecionamento, tempo limite de 10 s por tentativa,
 * no máximo 16 KB da resposta lidos (e descartados). `http://` só para o
 * webhook legado já cadastrado assim (marcado "inseguro" na tela).
 */
import { v } from "convex/values";
import { action, internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { safeFetch } from "./lib/safeFetchNode";
import { decryptSecret } from "./lib/secretCrypto";
import {
  buildWebhookBody,
  buildWebhookHeaders,
  describeDeliveryFailure,
  generateWebhookEventId,
  isInsecureWebhookUrl,
  testDeliveryId,
  WEBHOOK_MAX_RESPONSE_BYTES,
  WEBHOOK_TIMEOUT_MS,
  WEBHOOK_USER_AGENT,
  webhookTestData,
} from "./lib/webhookDelivery";

type SecretMaterial = {
  secret?: string;
  secretEncrypted?: string;
  previousSecretEncrypted?: string;
  previousSecretExpiresAt?: number;
};

async function resolveSecrets(m: SecretMaterial, now: number): Promise<{ secret: string; previous: string | null }> {
  const secret = m.secretEncrypted ? await decryptSecret(m.secretEncrypted) : (m.secret ?? "");
  let previous: string | null = null;
  if (m.previousSecretEncrypted && (m.previousSecretExpiresAt ?? 0) > now) {
    try {
      previous = await decryptSecret(m.previousSecretEncrypted);
    } catch {
      previous = null;
    }
  }
  return { secret, previous };
}

export type AttemptResult = { ok: boolean; httpStatus?: number; durationMs: number; error?: string };

/** Uma tentativa de POST. Nunca lança; nunca loga URL, corpo ou segredo. */
async function postOnce(args: {
  url: string;
  body: string;
  event: string;
  eventId: string;
  deliveryId: string;
  secret: string;
  previousSecret: string | null;
}): Promise<AttemptResult> {
  const started = Date.now();
  const headers = await buildWebhookHeaders({
    body: args.body,
    event: args.event,
    eventId: args.eventId,
    deliveryId: args.deliveryId,
    timestampSec: Math.floor(started / 1000),
    secret: args.secret,
    previousSecret: args.previousSecret,
  });
  const res = await safeFetch(args.url, {
    method: "POST",
    body: args.body,
    headers,
    contentTypes: ["*/*"],
    accept: "*/*",
    maxBytes: WEBHOOK_MAX_RESPONSE_BYTES,
    onOverflow: "truncate",
    timeoutMs: WEBHOOK_TIMEOUT_MS,
    maxRedirects: 0,
    allowUnprivilegedPorts: true,
    allowHttp: isInsecureWebhookUrl(args.url),
    userAgent: WEBHOOK_USER_AGENT,
  });
  const durationMs = Date.now() - started;
  if (res.ok) return { ok: true, httpStatus: res.status, durationMs };
  return {
    ok: false,
    ...(res.status ? { httpStatus: res.status } : {}),
    durationMs,
    error: describeDeliveryFailure(res.code, res.status),
  };
}

/** Worker de um webhook: pega um lote, entrega em paralelo, registra (e a mutation reagenda). */
export const internalDrain = internalAction({
  args: { webhookId: v.id("webhooks"), seq: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const claim = await ctx.runMutation(internal.webhookDeliveries.internalClaim, args);
    if (!claim || claim.items.length === 0) return null;
    let secrets: { secret: string; previous: string | null };
    try {
      secrets = await resolveSecrets(claim.material, Date.now());
    } catch {
      // Segredo ilegível (chave do deployment trocada?): falha registrada, sem detalhe.
      await ctx.runMutation(internal.webhookDeliveries.internalRecordResults, {
        ...args,
        results: claim.items.map((it) => ({
          deliveryId: it.deliveryId,
          attempt: it.attempt,
          ok: false,
          durationMs: 0,
          error: "Não consegui ler o segredo do webhook.",
        })),
      });
      return null;
    }
    const results = await Promise.all(
      claim.items.map(async (it) => {
        const r = await postOnce({
          url: claim.url,
          body: it.body,
          event: it.event,
          eventId: it.eventId,
          deliveryId: it.deliveryId,
          secret: secrets.secret,
          previousSecret: secrets.previous,
        });
        return { deliveryId: it.deliveryId, attempt: it.attempt, ...r };
      })
    );
    await ctx.runMutation(internal.webhookDeliveries.internalRecordResults, { ...args, results });
    return null;
  },
});

/** "Enviar teste": evento `webhook.test` com dados fictícios, uma tentativa, resultado na hora. */
export const sendTestWebhook = action({
  args: { webhookId: v.id("webhooks") },
  returns: v.object({
    ok: v.boolean(),
    httpStatus: v.optional(v.number()),
    durationMs: v.number(),
    error: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<AttemptResult> => {
    // Permissão (settings:manage + conta com e-mail) ANTES de qualquer rede.
    const m = await ctx.runQuery(internal.webhookDeliveries.internalTestMaterial, { webhookId: args.webhookId });
    const now = Date.now();
    const eventId = generateWebhookEventId();
    const body = buildWebhookBody({ eventId, event: "webhook.test", timestamp: now, data: webhookTestData(m.name) });
    let result: AttemptResult;
    try {
      const secrets = await resolveSecrets(m.material, now);
      result = await postOnce({
        url: m.url,
        body,
        event: "webhook.test",
        eventId,
        deliveryId: testDeliveryId(eventId),
        secret: secrets.secret,
        previousSecret: secrets.previous,
      });
    } catch {
      result = { ok: false, durationMs: 0, error: "Não consegui ler o segredo do webhook." };
    }
    await ctx.runMutation(internal.webhookDeliveries.internalRecordTest, {
      webhookId: args.webhookId as Id<"webhooks">,
      eventId,
      body,
      ...result,
    });
    return result;
  },
});
