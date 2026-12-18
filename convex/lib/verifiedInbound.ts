/**
 * Entrada "verificada" do cliente × entrada pela REST `POST /api/v1/conversations/receive`.
 *
 * A REST grava mensagem "do cliente" com a palavra da chave de API, sem nenhuma prova de que o cliente escreveu. As
 * decisões de envio que dependem de "o cliente escreveu" (exceção do opt-out, janela de 24 h do WhatsApp oficial e
 * teto de mensagens do agente sem resposta, `lib/restSendGuard.ts`) leem só a entrada verificada: a que veio do canal
 * real (bridge, Meta, webhook do provedor).
 *
 * Sem migração: `lastInboundAt` continua sendo gravado por toda entrada (fila, Atendente, métricas e a tela seguem
 * iguais). Na PRIMEIRA entrada pela REST numa conversa, o valor anterior de `lastInboundAt` (todo verificado até ali)
 * é congelado em `lastVerifiedInboundAt` (0 = nunca houve); daí em diante só o canal real avança esse campo.
 * Conversa sem o campo nunca recebeu pela REST, então `lastInboundAt` inteiro vale.
 */
import type { Doc } from "../_generated/dataModel";

/** Canais cuja entrada só vem do canal conectado: chave agente não registra "mensagem do cliente" neles. */
export const CONNECTED_ONLY_CHANNELS = ["whatsapp", "instagram", "messenger"] as const;

export function isConnectedChannelOnly(channel: string): boolean {
  return (CONNECTED_ONLY_CHANNELS as readonly string[]).includes(channel);
}

export const API_RECEIVE_AGENT_REFUSED =
  "Chaves que agem como agente não registram mensagens de cliente em WhatsApp, Instagram ou Messenger: essas mensagens entram sozinhas pelo canal conectado (Configurações → Canais). Para deixar algo registrado na conversa, use uma nota interna (POST /api/v1/conversations/send com isInternal: true).";

/** Próximo passo devolvido junto do 403 da REST. */
export const API_RECEIVE_AGENT_NEXT_STEP =
  "Conecte o número ou a conta em Configurações → Canais: as mensagens do cliente chegam por lá. Para anotar algo, envie uma nota interna (isInternal: true).";

/** Última entrada verificada do cliente (ms), ou undefined quando nunca houve. */
export function verifiedInboundAt(
  conversation: Pick<Doc<"conversations">, "lastInboundAt" | "lastVerifiedInboundAt">
): number | undefined {
  const at = conversation.lastVerifiedInboundAt ?? conversation.lastInboundAt;
  return at ? at : undefined;
}

/** Campos a gravar junto de `lastInboundAt: now` numa entrada (REST ou canal real). */
export function verifiedInboundPatch(
  conversation: Pick<Doc<"conversations">, "lastInboundAt" | "lastVerifiedInboundAt">,
  now: number,
  viaApi: boolean
): { lastVerifiedInboundAt?: number } {
  if (viaApi) {
    // Congela o que havia de verificado antes da 1ª entrada REST; depois disso não mexe.
    return conversation.lastVerifiedInboundAt === undefined
      ? { lastVerifiedInboundAt: conversation.lastInboundAt ?? 0 }
      : {};
  }
  // Canal real: só avança o campo quando ele já existe (senão `lastInboundAt` já é o verificado).
  return conversation.lastVerifiedInboundAt === undefined ? {} : { lastVerifiedInboundAt: now };
}
