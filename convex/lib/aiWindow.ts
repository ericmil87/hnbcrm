/** Janela de atendimento da IA, pura. Fora de `attendant.ts` para `lib/assumeIdle` usar a mesma regra sem ciclo. */
import type { ChannelTransport } from "./channelTransport";
import { META_AI_WINDOW_MARGIN_MS, metaConversationWindow } from "./metaSend";

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Janela de atendimento FECHADA para a IA (condição 11 da elegibilidade e a
 * medida da degradação do follow-up — um lugar só, para as duas nunca
 * divergirem). Instagram/Messenger usam a janela da Meta (`lib/metaSend.ts`:
 * 24 h da última inbound ou 7 dias do anúncio) MENOS 15 min de margem: a IA não
 * começa um turno que o dispatcher recusaria no fim da geração.
 */
export function aiWindowClosed(
  transport: ChannelTransport | null,
  conversation: { channel?: string; lastInboundAt?: number; windowOpenedByAdAt?: number },
  now: number
): boolean {
  // Conversa do Instagram/Messenger cujo config não resolve mais (sumiu entre
  // o claim e o commit): FECHADA. Nunca cai na régua do WhatsApp.
  if (transport === null && (conversation.channel === "instagram" || conversation.channel === "messenger")) {
    return true;
  }
  if (transport === "bridge") return false;
  if (transport === "instagram" || transport === "messenger") {
    const w = metaConversationWindow(transport, conversation, now);
    return !w.open || w.closesAt === undefined || w.closesAt - META_AI_WINDOW_MARGIN_MS <= now;
  }
  return !conversation.lastInboundAt || conversation.lastInboundAt + SERVICE_WINDOW_MS <= now;
}
