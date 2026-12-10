/**
 * Resposta automática do aparelho (Painel v2, PR-2, achado 13.3).
 *
 * A saudação/ausência do WhatsApp Business sai do PRÓPRIO celular pareado ao
 * bridge e chega pelo mesmo evento `Info.IsFromMe` do que alguém digita no app
 * (`conversations.internalReceiveDeviceMessage`). Nenhum campo do evento a
 * distingue (o whatsmeow não traz flag de saudação/ausência; o parser só carrega
 * `IsFromMe`, e as chaves de `metadata` dessas mensagens são as mesmas das
 * digitadas), então a regra é de tempo e tamanho:
 *
 *   mensagem de TEXTO do aparelho, no WhatsApp 1 a 1, que chega até 5 s depois
 *   da última mensagem do cliente (`conversation.lastInboundAt`) e tem 30
 *   caracteres ou mais. Ninguém digita 30 caracteres em 5 s.
 *
 * Histórico importado NUNCA é avaliado (mensagem antiga, tempo sem sentido) e
 * grupo também não. Tolerância de relógio: `sentAt` é o carimbo do WhatsApp (em
 * segundos, truncado) e `lastInboundAt` é a hora em que o NOSSO servidor gravou a
 * mensagem do cliente; a saudação pode ficar até ~2 s "antes" dela.
 *
 * Efeito: a mensagem leva `metadata.autoReply: true` e não carimba
 * `firstResponseAt`. Os próximos PRs (repasse ao responder, métricas) perguntam
 * só `isDeviceAutoReply(message)`; nunca reimplementam a regra.
 *
 * Limite conhecido: ausência com menos de 30 caracteres escapa; resposta rápida
 * colada em menos de 5 s é pega por engano. A regra vive só aqui.
 */
import type { Doc } from "../_generated/dataModel";

/** Chave em `messages.metadata` que marca a mensagem automática do aparelho. */
export const DEVICE_AUTO_REPLY_KEY = "autoReply" as const;
/** Janela depois da mensagem do cliente. */
export const AUTO_REPLY_WINDOW_MS = 5_000;
/** Tamanho mínimo do texto (depois de `trim`). */
export const AUTO_REPLY_MIN_CHARS = 30;
/** Quanto a mensagem do aparelho pode parecer anterior ao inbound (relógios diferentes). */
export const AUTO_REPLY_CLOCK_SKEW_MS = 2_000;

/** A mensagem gravada é automática do aparelho? Única pergunta que os outros módulos fazem. */
export function isDeviceAutoReply(message: { metadata?: Record<string, unknown> | null }): boolean {
  return message.metadata?.[DEVICE_AUTO_REPLY_KEY] === true;
}

export interface DeviceAutoReplyInput {
  channel: string;
  isGroup: boolean;
  contentType?: string;
  content: string;
  /** Instante da mensagem do aparelho (carimbo do WhatsApp, já limitado a "agora"). */
  sentAt: number;
  /** Última mensagem do cliente conhecida ANTES desta. */
  lastInboundAt?: number;
  importedFromHistory: boolean;
}

/** Regra pura: a mensagem que acabou de sair do aparelho é automática? */
export function detectDeviceAutoReply(input: DeviceAutoReplyInput): boolean {
  if (input.importedFromHistory) return false;
  if (input.isGroup) return false;
  if (input.channel !== "whatsapp") return false;
  if ((input.contentType ?? "text") !== "text") return false;
  if (input.lastInboundAt === undefined) return false;
  if (input.content.trim().length < AUTO_REPLY_MIN_CHARS) return false;
  const delta = input.sentAt - input.lastInboundAt;
  return delta >= -AUTO_REPLY_CLOCK_SKEW_MS && delta <= AUTO_REPLY_WINDOW_MS;
}

/**
 * Para o ingest do aparelho: `{ autoReply: true }` para espalhar no `metadata`
 * da mensagem (e decidir o carimbo), ou `{}`.
 */
export function deviceAutoReplyMark(args: {
  channel: string;
  conversation: Pick<Doc<"conversations">, "lastInboundAt" | "groupChatId">;
  contentType?: string;
  content: string;
  sentAt: number;
  metadata?: Record<string, unknown>;
}): { autoReply?: true } {
  const auto = detectDeviceAutoReply({
    channel: args.channel,
    isGroup: args.conversation.groupChatId !== undefined,
    contentType: args.contentType,
    content: args.content,
    sentAt: args.sentAt,
    lastInboundAt: args.conversation.lastInboundAt,
    importedFromHistory: args.metadata?.importedFromHistory === true,
  });
  return auto ? { [DEVICE_AUTO_REPLY_KEY]: true } : {};
}

// ── Reparo do passado (opsConversations.internalRestampFirstResponse) ─────────

/** Primeira resposta "humana" com menos disso desde o primeiro inbound é suspeita. */
export const RESTAMP_SUSPECT_GAP_MS = 10_000;
/** Quantas mensagens do início da conversa a op relê. */
export const RESTAMP_SCAN_MESSAGES = 12;

export type RestampMessage = Pick<
  Doc<"messages">,
  "_id" | "direction" | "senderType" | "content" | "contentType" | "createdAt" | "metadata" | "isInternal"
>;

export interface RestampResult {
  firstResponseAt?: number;
  firstResponderType?: "ai" | "human";
  /** Mensagens do aparelho que a regra reconhece como automáticas e ainda não têm a marca. */
  newlyDetectedAutoReplyIds: Array<RestampMessage["_id"]>;
}

/** Conversa entra no reparo? (1 a 1 de WhatsApp, respondedor humano, menos de 10 s). */
export function isRestampCandidate(
  c: Pick<Doc<"conversations">, "channel" | "groupChatId" | "firstInboundAt" | "firstResponseAt" | "firstResponderType">
): boolean {
  if (c.channel !== "whatsapp" || c.groupChatId !== undefined) return false;
  if (c.firstResponderType !== "human") return false;
  if (c.firstInboundAt === undefined || c.firstResponseAt === undefined) return false;
  return c.firstResponseAt - c.firstInboundAt < RESTAMP_SUSPECT_GAP_MS;
}

/**
 * Recalcula o carimbo de primeira resposta pelas primeiras mensagens (ordem de
 * `createdAt`). Mesma semântica de `firstResponsePatch`: só conta saída não
 * interna com `createdAt >= firstInboundAt`; a automática do aparelho é pulada.
 * Sem resposta nas mensagens lidas = carimbo vazio.
 */
export function recomputeFirstResponse(firstInboundAt: number, messages: RestampMessage[]): RestampResult {
  const inboundTimes = messages.filter((m) => m.direction === "inbound").map((m) => m.createdAt);
  const newlyDetectedAutoReplyIds: RestampResult["newlyDetectedAutoReplyIds"] = [];
  let found: { at: number; type: "ai" | "human" } | null = null;
  for (const m of messages) {
    if (m.direction !== "outbound" || m.isInternal) continue;
    const meta = (m.metadata ?? undefined) as Record<string, unknown> | undefined;
    let auto = isDeviceAutoReply(m);
    if (!auto && meta?.via === "device" && m.senderType === "human") {
      // `lastInboundAt` como o ingest teria visto: último inbound até a mensagem (com a tolerância de relógio).
      const before = inboundTimes.filter((t) => t <= m.createdAt + AUTO_REPLY_CLOCK_SKEW_MS);
      auto = detectDeviceAutoReply({
        channel: "whatsapp",
        isGroup: false,
        contentType: m.contentType,
        content: m.content,
        sentAt: m.createdAt,
        lastInboundAt: before.length > 0 ? Math.max(...before) : undefined,
        importedFromHistory: meta?.importedFromHistory === true,
      });
      if (auto) newlyDetectedAutoReplyIds.push(m._id);
    }
    if (auto || found) continue;
    if (m.createdAt < firstInboundAt) continue;
    found = { at: m.createdAt, type: m.senderType === "ai" ? "ai" : "human" };
  }
  return found
    ? { firstResponseAt: found.at, firstResponderType: found.type, newlyDetectedAutoReplyIds }
    : { newlyDetectedAutoReplyIds };
}
