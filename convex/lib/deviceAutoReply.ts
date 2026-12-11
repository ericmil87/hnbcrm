/**
 * Resposta automática do aparelho (Painel v2, PR-2, achado 13.3; regra do turno no PR-2b).
 *
 * A saudação/ausência do WhatsApp Business sai do PRÓPRIO celular pareado ao
 * bridge e chega pelo mesmo evento `Info.IsFromMe` do que alguém digita no app
 * (`conversations.internalReceiveDeviceMessage`). Nenhum campo do evento a
 * distingue (o whatsmeow não traz flag de saudação/ausência; o parser só carrega
 * `IsFromMe`, e as chaves de `metadata` dessas mensagens são as mesmas das
 * digitadas), então a regra é de tempo e tamanho, em três partes:
 *
 *  1. PRÉ-FILTRO (puro, sem leitura): mensagem de TEXTO do aparelho, no WhatsApp
 *     1 a 1, com 30 caracteres ou mais, que chega entre −2 s e +5 s da última
 *     mensagem do cliente (`conversation.lastInboundAt`);
 *  2. INÍCIO DO TURNO: a mesma janela (−2 s a +5 s) medida a partir do inbound
 *     mais antigo da sequência contígua de inbounds imediatamente anterior à
 *     mensagem (nota interna não quebra a sequência; qualquer outra saída quebra);
 *  3. SILÊNCIO ANTES DO TURNO: a mensagem não interna imediatamente anterior ao
 *     início do turno (de qualquer direção) não existe ou é de pelo menos 2 min
 *     antes dele (`AUTO_REPLY_QUIET_BEFORE_TURN_MS`).
 *
 * Por que 2 e 3 (medido em PROD, 1.286 mensagens do aparelho de uma conta que
 * atende pelo celular): só o pré-filtro disparou 24 vezes, 5 saudações e 19
 * respostas humanas (a pessoa já digitava enquanto o cliente mandava várias
 * mensagens, ou respondia em < 5 s a um único inbound no meio de uma conversa
 * em andamento). O início do turno sozinho ainda pegava 12 das 19. Com 60 s de
 * silêncio as 5 saudações continuam (todas sem nenhuma mensagem antes do turno,
 * delta −0,15 s a +2,84 s) e sobram 2 falsos (mensagem anterior 81 s e 100 s
 * antes do turno); com 120 s, zero.
 *
 * Custo: as partes 2 e 3 só rodam quando o pré-filtro dispara (~2% das
 * mensagens do aparelho): UMA leitura indexada de até `AUTO_REPLY_TURN_SCAN`
 * mensagens (`resolveDeviceAutoReply`). Se o lote acabar sem achar a mensagem
 * anterior ao turno e a conversa tiver mais mensagens que o lote (turno longo ou
 * conversa ativa), NÃO é automática; se a conversa inteira coube, vale o silêncio.
 *
 * Histórico importado NUNCA é avaliado (mensagem antiga, tempo sem sentido) e
 * grupo também não. Tolerância de relógio: `sentAt` é o carimbo do WhatsApp (em
 * segundos, truncado) e o `createdAt` do inbound é a hora em que o NOSSO servidor
 * o gravou; a saudação pode ficar até ~2 s "antes" dele.
 *
 * Efeito: a mensagem leva `metadata.autoReply: true` e não carimba
 * `firstResponseAt`. Os outros módulos (repasse ao responder, métricas) perguntam
 * só `isDeviceAutoReply(message)`; nunca reimplementam a regra.
 *
 * Limites conhecidos: ausência com menos de 30 caracteres escapa; texto colado
 * de 30+ caracteres em até 5 s da primeira mensagem de um turno que começa depois
 * de 2 min de silêncio é pego por engano; mensagem de ausência disparada no meio
 * de uma conversa ativa (menos de 2 min desde a mensagem anterior) deixa de ser
 * reconhecida. A regra vive só aqui.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** Chave em `messages.metadata` que marca a mensagem automática do aparelho. */
export const DEVICE_AUTO_REPLY_KEY = "autoReply" as const;
/** Janela depois da mensagem do cliente. */
export const AUTO_REPLY_WINDOW_MS = 5_000;
/** Tamanho mínimo do texto (depois de `trim`). */
export const AUTO_REPLY_MIN_CHARS = 30;
/** Quanto a mensagem do aparelho pode parecer anterior ao inbound (relógios diferentes). */
export const AUTO_REPLY_CLOCK_SKEW_MS = 2_000;
/** Silêncio mínimo antes do início do turno (mensagem anterior, qualquer direção). */
export const AUTO_REPLY_QUIET_BEFORE_TURN_MS = 120_000;
/** Quantas mensagens a leitura do turno olha (do ingest e das ops, o mesmo número). */
export const AUTO_REPLY_TURN_SCAN = 8;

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

/** Pré-filtro puro (parte 1): sem ele a mensagem nunca é automática e nada é lido. */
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
 * Pré-filtro do ingest: `{ autoReply: true }` quando a parte 1 passa, ou `{}`.
 * A decisão final é de `resolveDeviceAutoReply` (partes 2 e 3).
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

// ── Turno do cliente (partes 2 e 3) ──────────────────────────────────────────

export type TurnMessage = Pick<Doc<"messages">, "_id" | "direction" | "isInternal" | "createdAt">;

export interface DeviceTurn {
  /** Inbound mais antigo da sequência contígua. */
  turnStartAt: number;
  /** Inbound mais recente da sequência (o `lastInboundAt` que o ingest via). */
  lastInboundAt: number;
  /** Mensagem não interna imediatamente anterior ao turno; ausente = não existe. */
  previousAt?: number;
}

const isInternalMessage = (m: Pick<TurnMessage, "direction" | "isInternal">) =>
  m.direction === "internal" || m.isInternal === true;

/**
 * Turno do cliente imediatamente anterior à mensagem do aparelho em `sentAt`.
 * Mesma função para o ingest e para as ops (o critério não pode divergir).
 *
 * `neighbors`: mensagens da conversa em qualquer ordem (a própria mensagem é
 * excluída por `selfId`). `complete`: não existe mensagem mais antiga do que as
 * de `neighbors`.
 *
 * Relógios: o inbound tem `createdAt` do servidor e a mensagem do aparelho tem
 * `createdAt = sentAt` do WhatsApp. Entram as mensagens com `createdAt <=
 * sentAt + 2 s` (o inbound que disparou a saudação pode ter sido gravado até 2 s
 * "depois" dela); das que ficam nessa folga, só inbounds contam (uma saída com
 * `createdAt > sentAt` é posterior à mensagem, ex. outra mensagem do aparelho
 * gravada fora de ordem). Ficam as `AUTO_REPLY_TURN_SCAN` mais recentes; se a
 * lista chegar a esse tamanho, a parte mais antiga é desconhecida.
 *
 * `null` = sem turno (a mensagem mais recente não é inbound) ou inconclusivo (o
 * lote acabou dentro do turno e há mensagens mais antigas).
 */
export function findDeviceTurn(
  neighbors: TurnMessage[],
  opts: { sentAt: number; complete: boolean; selfId?: Id<"messages"> }
): DeviceTurn | null {
  let pool = neighbors
    .filter((m) => m._id !== opts.selfId && m.createdAt <= opts.sentAt + AUTO_REPLY_CLOCK_SKEW_MS)
    .sort((a, b) => b.createdAt - a.createdAt);
  let complete = opts.complete;
  if (pool.length >= AUTO_REPLY_TURN_SCAN) {
    pool = pool.slice(0, AUTO_REPLY_TURN_SCAN);
    complete = false;
  }
  const relevant = pool.filter(
    (m) => !isInternalMessage(m) && (m.direction === "inbound" || m.createdAt <= opts.sentAt)
  );
  if (relevant[0]?.direction !== "inbound") return null;
  let i = 0;
  while (i < relevant.length && relevant[i].direction === "inbound") i++;
  const turn = { turnStartAt: relevant[i - 1].createdAt, lastInboundAt: relevant[0].createdAt };
  if (i < relevant.length) return { ...turn, previousAt: relevant[i].createdAt };
  return complete ? turn : null;
}

/** Partes 2 e 3 sobre o turno achado. */
export function isAutoReplyTurn(sentAt: number, turn: DeviceTurn | null): boolean {
  if (!turn) return false;
  const delta = sentAt - turn.turnStartAt;
  if (delta < -AUTO_REPLY_CLOCK_SKEW_MS || delta > AUTO_REPLY_WINDOW_MS) return false;
  return turn.previousAt === undefined || turn.turnStartAt - turn.previousAt >= AUTO_REPLY_QUIET_BEFORE_TURN_MS;
}

/**
 * Regra completa para uma mensagem do aparelho JÁ GRAVADA (ops): pré-filtro com
 * o `lastInboundAt` do turno + partes 2 e 3. `neighbors` como em `findDeviceTurn`.
 */
export function evaluateStoredDeviceMessage(
  m: Pick<Doc<"messages">, "_id" | "content" | "contentType" | "createdAt" | "metadata">,
  neighbors: TurnMessage[],
  complete: boolean
): boolean {
  const turn = findDeviceTurn(neighbors, { sentAt: m.createdAt, complete, selfId: m._id });
  const meta = (m.metadata ?? undefined) as Record<string, unknown> | undefined;
  const pre = detectDeviceAutoReply({
    channel: "whatsapp",
    isGroup: false,
    contentType: m.contentType,
    content: m.content,
    sentAt: m.createdAt,
    lastInboundAt: turn?.lastInboundAt,
    importedFromHistory: meta?.importedFromHistory === true,
  });
  return pre && isAutoReplyTurn(m.createdAt, turn);
}

/**
 * Ingest do aparelho (`internalReceiveDeviceMessage`, antes do insert):
 * `{ autoReply: true }` para espalhar no `metadata` (e decidir o carimbo), ou `{}`.
 * Sem leitura quando o pré-filtro não passa; quando passa, UMA leitura de até
 * `AUTO_REPLY_TURN_SCAN` mensagens (`by_conversation_and_created`, desc, até
 * `sentAt + 2 s`). A mensagem ainda não foi gravada, então não entra no lote; o
 * eco do que o CRM enviou nem chega aqui (morre na idempotência de `externalId`).
 */
export async function resolveDeviceAutoReply(
  ctx: QueryCtx,
  args: Parameters<typeof deviceAutoReplyMark>[0] & { conversation: Pick<Doc<"conversations">, "_id"> }
): Promise<{ autoReply?: true }> {
  const mark = deviceAutoReplyMark(args);
  if (!mark.autoReply) return {};
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) =>
      q.eq("conversationId", args.conversation._id).lte("createdAt", args.sentAt + AUTO_REPLY_CLOCK_SKEW_MS)
    )
    .order("desc")
    .take(AUTO_REPLY_TURN_SCAN);
  const turn = findDeviceTurn(recent, { sentAt: args.sentAt, complete: recent.length < AUTO_REPLY_TURN_SCAN });
  return isAutoReplyTurn(args.sentAt, turn) ? mark : {};
}

// ── Reparo do passado (opsConversations.internalRestampFirstResponse) ─────────

/** Primeira resposta "humana" com menos disso desde o primeiro inbound é suspeita. */
export const RESTAMP_SUSPECT_GAP_MS = 10_000;
/** Quantas mensagens a op relê a partir do primeiro inbound. */
export const RESTAMP_SCAN_MESSAGES = 12;

export type RestampMessage = Pick<
  Doc<"messages">,
  "_id" | "direction" | "senderType" | "content" | "contentType" | "createdAt" | "metadata" | "isInternal"
>;

export interface RestampResult {
  firstResponseAt?: number;
  firstResponderType?: "ai" | "human";
  /** Leitura cortada sem resposta: nada a escrever. */
  inconclusive?: true;
  /** Mensagens do aparelho que a regra reconhece como automáticas e ainda não têm a marca. */
  newlyDetectedAutoReplyIds: Array<RestampMessage["_id"]>;
  /**
   * Mensagens do aparelho com a marca que a regra atual NÃO reconhece (marcas
   * erradas da regra antiga). Ausente quando não há nenhuma.
   */
  falseAutoReplyIds?: Array<RestampMessage["_id"]>;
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
 * A saída GRAVADA conta como primeira resposta? Espelha exatamente quem chama
 * `firstResponsePatch` ao vivo (lib/conversationTiming.ts), para a op não
 * divergir do ingest. Hoje carimbam: `applyOutboundMessageSideEffects` (IA,
 * envio da equipe, encaminhar, campanha inclusive template de campanha,
 * boas-vindas do site, Nova conversa), `sendMessage`/envio pela REST (não
 * interno), agendadas e o aparelho. NÃO carimbam:
 *  - nota interna (`direction: "internal"` / `isInternal`);
 *  - mensagem da agenda (`metadata.schedNotice`: lembrete, presença,
 *    aviso de mudança — lib/schedReminderOps.ts e lib/schedCustomerNoticeOps.ts);
 *  - template enviado à mão (`conversations.sendTemplate`: `metadata.template`
 *    SEM `metadata.campaign`; o template de campanha passa pelos side effects e carimba);
 *  - resposta automática do aparelho (`metadata.autoReply`).
 * A regra de tempo (`createdAt >= firstInboundAt`) fica no chamador, como em `firstResponsePatch`.
 */
export function countsAsFirstResponse(
  m: Pick<Doc<"messages">, "direction" | "isInternal" | "metadata">
): boolean {
  if (m.direction !== "outbound" || m.isInternal) return false;
  const meta = (m.metadata ?? undefined) as Record<string, unknown> | undefined;
  if (meta?.schedNotice !== undefined) return false;
  if (meta?.template !== undefined && meta?.campaign === undefined) return false;
  if (isDeviceAutoReply(m)) return false;
  return true;
}

/**
 * Recalcula o carimbo de primeira resposta pelas mensagens lidas a partir do
 * primeiro inbound (ordem de `createdAt`; o chamador lê desde
 * `firstInboundAt - AUTO_REPLY_CLOCK_SKEW_MS`). Mesma semântica de
 * `firstResponsePatch` + `countsAsFirstResponse`; a automática do aparelho é
 * pulada. Sem resposta: carimbo vazio se a leitura foi COMPLETA; leitura
 * cortada (`truncated`) sem resposta = `inconclusive` (o chamador não escreve:
 * a resposta real pode estar adiante).
 *
 * Cada mensagem do aparelho é avaliada com a MESMA regra do ingest
 * (`evaluateStoredDeviceMessage` → `findDeviceTurn`), sobre as mensagens lidas
 * mais `before` (as mais recentes ANTERIORES à leitura, para achar a mensagem
 * antes do primeiro turno; `beforeComplete` = não há outras mais antigas).
 * Marcada e não reconhecida vai para `falseAutoReplyIds`; com `unmarkFalse`
 * ela deixa de ser automática também no carimbo.
 */
export function recomputeFirstResponse(
  firstInboundAt: number,
  messages: RestampMessage[],
  opts: { truncated: boolean; before?: TurnMessage[]; beforeComplete?: boolean; unmarkFalse?: boolean } = { truncated: false }
): RestampResult {
  const neighbors: TurnMessage[] = [...(opts.before ?? []), ...messages];
  const complete = opts.beforeComplete ?? true;
  const newlyDetectedAutoReplyIds: RestampResult["newlyDetectedAutoReplyIds"] = [];
  const falseAutoReplyIds: RestampMessage["_id"][] = [];
  let found: { at: number; type: "ai" | "human" } | null = null;
  for (const m of messages) {
    if (m.direction !== "outbound" || m.isInternal) continue;
    const meta = (m.metadata ?? undefined) as Record<string, unknown> | undefined;
    let counted: Pick<Doc<"messages">, "direction" | "isInternal" | "metadata"> = m;
    if (meta?.via === "device" && m.senderType === "human" && meta?.importedFromHistory !== true) {
      const marked = isDeviceAutoReply(m);
      const auto = evaluateStoredDeviceMessage(m, neighbors, complete);
      if (auto) {
        if (!marked) newlyDetectedAutoReplyIds.push(m._id);
        continue;
      }
      if (marked) {
        falseAutoReplyIds.push(m._id);
        if (!opts.unmarkFalse) continue;
        const rest = { ...meta };
        delete rest[DEVICE_AUTO_REPLY_KEY];
        counted = { ...m, metadata: rest };
      }
    }
    if (found || !countsAsFirstResponse(counted)) continue;
    if (m.createdAt < firstInboundAt) continue;
    found = { at: m.createdAt, type: m.senderType === "ai" ? "ai" : "human" };
  }
  const extra = falseAutoReplyIds.length > 0 ? { falseAutoReplyIds } : {};
  if (found) return { firstResponseAt: found.at, firstResponderType: found.type, newlyDetectedAutoReplyIds, ...extra };
  return opts.truncated ? { inconclusive: true, newlyDetectedAutoReplyIds, ...extra } : { newlyDetectedAutoReplyIds, ...extra };
}
