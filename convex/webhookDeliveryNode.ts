"use node";
/**
 * Rede dos webhooks de saída. Todo POST sai por `safeFetch`
 * (`lib/safeFetchNode.ts`): IP validado depois do DNS e conexão no IP
 * validado; tempo limite de 30 s por tentativa; no máximo 16 KB da resposta
 * lidos (e descartados). Redirecionamento: segue até 3 saltos 307/308
 * (mesmo método, corpo e cabeçalhos), cada salto revalidado e sempre para
 * `https://`; 302/303 contam como entregue e 301 como não entregue, sem
 * nova tentativa (`classifyDeliveryFailure`); prazo estourado também não
 * repete. `http://` só para o webhook legado já cadastrado assim (marcado
 * "inseguro" na tela).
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
  classifyDeliveryFailure,
  describeDeliveryFailure,
  generateWebhookEventId,
  isInsecureWebhookUrl,
  testDeliveryId,
  urlOrigin,
  WEBHOOK_DRAIN_BUDGET_MS,
  WEBHOOK_MAX_REDIRECTS,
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

const SECRET_UNREADABLE = "Não consegui ler o segredo do webhook.";
const SECRET_EMPTY = "Segredo do webhook vazio: gere um novo segredo.";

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

/** Segredos prontos para assinar, ou o erro curto do histórico (ilegível / vazio). */
async function secretsOrError(
  m: SecretMaterial,
  now: number
): Promise<{ ok: true; secret: string; previous: string | null } | { ok: false; error: string }> {
  try {
    const s = await resolveSecrets(m, now);
    if (!s.secret) return { ok: false, error: SECRET_EMPTY };
    return { ok: true, ...s };
  } catch {
    // Chave do deployment trocada/ausente: falha registrada, sem detalhe.
    return { ok: false, error: SECRET_UNREADABLE };
  }
}

type ClaimedBatch = {
  url: string;
  material: SecretMaterial;
  items: { deliveryId: Id<"webhookDeliveries">; attempt: number; eventId: string; event: string; body: string }[];
} | null;

export type AttemptResult = {
  ok: boolean;
  httpStatus?: number;
  durationMs: number;
  error?: string;
  /** Entregue depois de 307/308 para outra origin. */
  redirectOrigin?: string;
  /** Falha que não deve ser repetida (3xx, prazo estourado, URL/IP recusado). */
  noRetry?: boolean;
};

/** Opções do POST de webhook (exportadas para o teste conferir tempo limite e saltos). */
export function webhookFetchOptions(args: { url: string; body: string; headers: Record<string, string> }) {
  return {
    method: "POST" as const,
    body: args.body,
    headers: args.headers,
    contentTypes: ["*/*"],
    accept: "*/*",
    maxBytes: WEBHOOK_MAX_RESPONSE_BYTES,
    onOverflow: "truncate" as const,
    timeoutMs: WEBHOOK_TIMEOUT_MS,
    maxRedirects: WEBHOOK_MAX_REDIRECTS,
    followPostRedirects: true,
    allowUnprivilegedPorts: true,
    allowHttp: isInsecureWebhookUrl(args.url),
    userAgent: WEBHOOK_USER_AGENT,
  };
}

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
  try {
    const headers = await buildWebhookHeaders({
      body: args.body,
      event: args.event,
      eventId: args.eventId,
      deliveryId: args.deliveryId,
      timestampSec: Math.floor(started / 1000),
      secret: args.secret,
      previousSecret: args.previousSecret,
    });
    const res = await safeFetch(args.url, webhookFetchOptions({ url: args.url, body: args.body, headers }));
    const durationMs = Date.now() - started;
    if (res.ok) {
      const finalOrigin = res.redirects > 0 ? urlOrigin(res.finalUrl) : "";
      return {
        ok: true,
        httpStatus: res.status,
        durationMs,
        ...(finalOrigin ? { redirectOrigin: finalOrigin } : {}),
      };
    }
    const verdict = classifyDeliveryFailure(res.code, res.status);
    // 302/303 depois do POST: o receptor recebeu (não seguimos o redirect).
    if (verdict.delivered) return { ok: true, ...(res.status ? { httpStatus: res.status } : {}), durationMs };
    return {
      ok: false,
      ...(res.status ? { httpStatus: res.status } : {}),
      durationMs,
      error: describeDeliveryFailure(res.code, res.status, res.reason),
      ...(verdict.retry ? {} : { noRetry: true }),
    };
  } catch {
    return { ok: false, durationMs: Date.now() - started, error: "Falha inesperada no envio." };
  }
}

/**
 * Worker de um webhook: em laço, pega um lote (até 10), entrega em paralelo e
 * registra, até acabar o vencido ou o orçamento (`WEBHOOK_DRAIN_BUDGET_MS`);
 * então `internalFinishDrain` reagenda (ou deixa ocioso).
 */
export const internalDrain = internalAction({
  args: { webhookId: v.id("webhooks"), seq: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const started = Date.now();
    while (true) {
      const claim: ClaimedBatch = await ctx.runMutation(internal.webhookDeliveries.internalClaim, args);
      if (!claim) return null; // obsoleto ou webhook desativado/apagado
      if (claim.items.length === 0) break;
      const secrets = await secretsOrError(claim.material, Date.now());
      const results = await Promise.all(
        claim.items.map(async (it) => {
          const base = { deliveryId: it.deliveryId, attempt: it.attempt };
          if (!secrets.ok) return { ...base, ok: false, durationMs: 0, error: secrets.error };
          try {
            const r = await postOnce({
              url: claim.url,
              body: it.body,
              event: it.event,
              eventId: it.eventId,
              deliveryId: it.deliveryId,
              secret: secrets.secret,
              previousSecret: secrets.previous,
            });
            return { ...base, ...r };
          } catch {
            // Uma entrega com problema não derruba as outras do lote.
            return { ...base, ok: false, durationMs: 0, error: "Falha inesperada no envio." };
          }
        })
      );
      await ctx.runMutation(internal.webhookDeliveries.internalRecordResults, { ...args, results });
      if (Date.now() - started >= WEBHOOK_DRAIN_BUDGET_MS) break;
    }
    await ctx.runMutation(internal.webhookDeliveries.internalFinishDrain, args);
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
  handler: async (ctx, args): Promise<Omit<AttemptResult, "redirectOrigin">> => {
    // Permissão (settings:manage + conta com e-mail) ANTES de qualquer rede.
    const m = await ctx.runQuery(internal.webhookDeliveries.internalTestMaterial, { webhookId: args.webhookId });
    const now = Date.now();
    const eventId = generateWebhookEventId();
    const body = buildWebhookBody({ eventId, event: "webhook.test", timestamp: now, data: webhookTestData(m.name) });
    const secrets = await secretsOrError(m.material, now);
    let result: AttemptResult;
    if (!secrets.ok) {
      result = { ok: false, durationMs: 0, error: secrets.error };
    } else {
      result = await postOnce({
        url: m.url,
        body,
        event: "webhook.test",
        eventId,
        deliveryId: testDeliveryId(eventId),
        secret: secrets.secret,
        previousSecret: secrets.previous,
      });
    }
    const { redirectOrigin: _ignored, noRetry: _noRetry, ...shown } = result;
    await ctx.runMutation(internal.webhookDeliveries.internalRecordTest, {
      webhookId: args.webhookId as Id<"webhooks">,
      eventId,
      body,
      ...shown,
    });
    return shown;
  },
});
