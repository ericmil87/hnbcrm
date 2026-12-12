/**
 * Eventos de entrega de mensagem (frente M): `message.status_updated` (enviada pelo provedor, entregue, lida, falhou)
 * e `message.send_failed` (falha definitiva de envio). Chamados SÓ dos pontos que decidem o status de entrega:
 *  - `whatsapp.internalMarkDispatched` / `metaMessaging` (provedor aceitou = `sent`);
 *  - `conversations.internalUpdateDeliveryStatus` e `internalMarkDeliveredUpToWatermark` (recibos);
 *  - `whatsapp.markDispatchFailedCore`, `metaMessaging.internalMarkDispatchFailed` e o bloqueio do modo leitura em
 *    `lib/outboundDispatch.ts` (falha).
 *
 * Volume: um recibo por mensagem enviada, às vezes três. `message.status_updated` é OPT-IN (`optIn: true` no
 * catálogo): só agenda para webhook que o lista pelo nome (`*` não recebe) e nunca vai ao feed (`feed: false`). A
 * leitura de `webhooks` é uma por transação (memo da porta); o recibo por marca-d'água sai como UM evento agregado.
 * Payload sem texto nem telefone: o motivo da falha passa por `maskDigitRuns` (erros do bridge citam o JID).
 */
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { maskDigitRuns } from "./telegramFormat";
import { scheduleWebhookEvent } from "./webhookDispatch";

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";

/** Motivo legível e curto, sem número de telefone. */
export function safeFailureReason(detail: string | undefined): string | undefined {
  if (!detail) return undefined;
  return maskDigitRuns(detail).slice(0, 200);
}

export async function emitMessageStatusUpdated(
  ctx: MutationCtx,
  message: Pick<Doc<"messages">, "_id" | "organizationId" | "conversationId" | "leadId">,
  status: DeliveryStatus
): Promise<void> {
  await scheduleWebhookEvent(ctx, {
    organizationId: message.organizationId,
    event: "message.status_updated",
    payload: {
      messageId: message._id,
      messageIds: [message._id],
      conversationId: message.conversationId,
      ...(message.leadId ? { leadId: message.leadId } : {}),
      status,
    },
  });
}

/** Teto de ids num evento agregado (a marca-d'água lê no máximo isso). */
export const STATUS_EVENT_MAX_IDS = 200;

/**
 * Recibo por marca-d'água (várias mensagens da MESMA conversa sobem juntas): UM evento com `messageIds[]` (até 200),
 * em vez de um job por mensagem. `messageId` = a primeira da lista (a mais recente).
 */
export async function emitMessagesStatusUpdated(
  ctx: MutationCtx,
  messages: ReadonlyArray<Pick<Doc<"messages">, "_id" | "organizationId" | "conversationId" | "leadId">>,
  status: DeliveryStatus
): Promise<void> {
  if (messages.length === 0) return;
  const first = messages[0];
  const leadId = messages.find((m) => m.leadId)?.leadId;
  await scheduleWebhookEvent(ctx, {
    organizationId: first.organizationId,
    event: "message.status_updated",
    payload: {
      messageId: first._id,
      messageIds: messages.slice(0, STATUS_EVENT_MAX_IDS).map((m) => m._id),
      conversationId: first.conversationId,
      ...(leadId ? { leadId } : {}),
      status,
    },
  });
}

/** Falha definitiva: `message.status_updated` (`failed`) + `message.send_failed`, com o mesmo motivo mascarado. */
export async function emitMessageSendFailed(
  ctx: MutationCtx,
  message: Pick<Doc<"messages">, "_id" | "organizationId" | "conversationId" | "leadId">,
  info: { errorCode?: number; errorKind?: string; detail?: string }
): Promise<void> {
  await emitMessageStatusUpdated(ctx, message, "failed");
  const reason = safeFailureReason(info.detail);
  await scheduleWebhookEvent(ctx, {
    organizationId: message.organizationId,
    event: "message.send_failed",
    payload: {
      messageId: message._id,
      conversationId: message.conversationId,
      ...(message.leadId ? { leadId: message.leadId } : {}),
      ...(info.errorCode !== undefined ? { errorCode: info.errorCode } : {}),
      ...(info.errorKind ? { errorKind: info.errorKind } : {}),
      ...(reason ? { reason } : {}),
    },
  });
}
