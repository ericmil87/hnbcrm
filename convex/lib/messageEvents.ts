/**
 * Eventos de entrega de mensagem (frente M): `message.status_updated` (enviada pelo provedor, entregue, lida, falhou)
 * e `message.send_failed` (falha definitiva de envio). Chamados SÓ dos pontos que decidem o status de entrega:
 *  - `whatsapp.internalMarkDispatched` / `metaMessaging` (provedor aceitou = `sent`);
 *  - `conversations.internalUpdateDeliveryStatus` e `internalMarkDeliveredUpToWatermark` (recibos);
 *  - `whatsapp.markDispatchFailedCore`, `metaMessaging.internalMarkDispatchFailed` e o bloqueio do modo leitura em
 *    `lib/outboundDispatch.ts` (falha).
 *
 * Volume: um recibo por mensagem enviada, às vezes três. A porta só agenda quando há webhook inscrito no evento (org
 * sem webhook lê 0 documentos), e `message.status_updated` nunca vai ao feed (`feed: false` no catálogo).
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
      conversationId: message.conversationId,
      ...(message.leadId ? { leadId: message.leadId } : {}),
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
