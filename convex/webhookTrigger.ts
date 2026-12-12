import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { WEBHOOK_SCAN_LIMIT, webhookMatches } from "./lib/webhookDispatch";
import { buildWebhookBody, generateWebhookEventId } from "./lib/webhookDelivery";
import { enqueueDelivery } from "./lib/webhookQueue";
import { redactEventPayload } from "./lib/webhookEvents";

/**
 * Enfileira um evento. Agendada DIRETO pela porta `scheduleWebhookEvent`
 * (`lib/webhookDispatch.ts`), e também pelo shim legado
 * `nodeActions.triggerWebhooks` (jobs já agendados antes do deploy). Relê os
 * webhooks com o MESMO predicado do gate (o webhook pode ter sido desativado
 * entre o agendamento e aqui), grava o corpo UMA vez (`webhookPayloads`,
 * compartilhado pelas entregas) e cria uma entrega por webhook. A rede fica com
 * o worker de cada webhook. `eventId` opcional: ausente, é gerado aqui
 * (`evt_` + 24 hex); o mesmo id vai no corpo (`id`) e no cabeçalho
 * `X-HNBCRM-Event-Id`. O `timestamp` do corpo é a hora do enfileiramento (≈ hora
 * do evento) e não muda entre tentativas.
 */
export const internalEnqueueEvent = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    event: v.string(),
    payload: v.any(),
    eventId: v.optional(v.string()),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    const webhooks = await ctx.db
      .query("webhooks")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(WEBHOOK_SCAN_LIMIT);
    const matching = webhooks.filter((w) => webhookMatches(w, args.event));
    if (matching.length === 0) return 0;
    const now = Date.now();
    // `eventId` vem da porta (`newEventId`, o MESMO da linha do feed); o gerador local é só reserva para jobs antigos.
    const eventId = args.eventId ?? generateWebhookEventId();
    // `redactPii` (Mascarar dados pessoais) é decidido AQUI, antes de montar e assinar o corpo: no máximo duas variantes
    // gravadas (mascarada e completa), só as que têm destinatário. O worker e o "Reenviar" usam o corpo gravado.
    const variants: Array<{ redact: boolean; hooks: typeof matching }> = [
      { redact: false, hooks: matching.filter((w) => w.redactPii !== true) },
      { redact: true, hooks: matching.filter((w) => w.redactPii === true) },
    ];
    for (const variant of variants) {
      if (variant.hooks.length === 0) continue;
      const data = variant.redact ? redactEventPayload(args.event, args.payload) : args.payload;
      const payloadId = await ctx.db.insert("webhookPayloads", {
        organizationId: args.organizationId,
        eventId,
        event: args.event,
        body: buildWebhookBody({ eventId, event: args.event, timestamp: now, data }),
        ...(variant.redact ? { redacted: true } : {}),
        createdAt: now,
      });
      for (const webhook of variant.hooks) {
        await enqueueDelivery(ctx, { webhook, eventId, event: args.event, payloadId, now });
      }
    }
    return matching.length;
  },
});
