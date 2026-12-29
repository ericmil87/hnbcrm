/**
 * "A IA espera quando a equipe responde" (porta única).
 *
 * Com a opção da conta ligada (`aiConfig.humanHold.replyHoldMinutes`), uma
 * resposta HUMANA de verdade numa conversa 1:1 pausa a IA SÓ naquela conversa,
 * com prazo (`at + X`, renovado a cada resposta) ou até alguém devolver. A pausa
 * é a de sempre (`conversations.aiPausedUntil`, condição 4 da elegibilidade,
 * relida no claim e no commit) mais a marca `aiPauseInfo`, que diz de onde veio.
 *
 * Chamado nos MESMOS três ganchos de `maybeAcceptHandoffOnReply`, depois dele:
 * `sendMessage`, `applyOutboundMessageSideEffects` com `humanReply` e
 * `internalReceiveDeviceMessage` (guard: `humanHoldPort.test.ts`).
 *
 * INVARIANTE: opção ausente = NENHUMA escrita e no máximo uma leitura (o doc da
 * organização). Nada é lido antes das recusas puras.
 *
 * Errar para o lado de não pausar é o comportamento de sempre; por isso todo caso
 * duvidoso (saudação/ausência, eco do próprio CRM, mensagem atrasada) não pausa.
 *
 * Pausa de AGENTE viva (`aiPausedByAgentId`): a pessoa passa na frente. A pausa dele
 * fica como está e a resposta humana grava prazo PRÓPRIO (`aiPauseInfo.heldUntil`),
 * durante o qual o agente não escreve nem retoma. Trocar a marca dele pela nossa
 * transformaria "30 min" em "até alguém devolver" sem ninguém ter pedido.
 *
 * Retomada (`convex/humanHold.ts`): o cliente que escreve durante uma espera COM PRAZO arma um despertar para o
 * vencimento (`armHumanHoldWake`), no máximo um vivo por conversa. Sem cron.
 */
import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isOtherAppEcho } from "./attendantClassify";
import { sha256Hex } from "./auditText";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { aiPauseFields, humanReplyHeldUntil, isHumanReplyHeld, isPauseOwnedByReply } from "./conversationAiMode";
import { AUTO_REPLY_CLOCK_SKEW_MS, isDeviceAutoReply } from "./deviceAutoReply";
import { getRuntime, upsertRuntime, type ConversationRuntime } from "./conversationRuntime";
import { getLeadRef } from "./leadRef";

/** Valores de "espera ao responder" além de "até alguém devolver" (minutos). */
export const HUMAN_REPLY_HOLD_MINUTES = [15, 30, 60, 120] as const;
export type ReplyHoldSetting = number | "until_returned";

/** Saída do CRM sem `externalId` há menos que isto, com o mesmo conteúdo = a mensagem do aparelho pode ser o eco dela. */
export const ECHO_SUSPECT_WINDOW_MS = 2 * 60_000;
/** Quantas mensagens recentes a suspeita de eco olha. */
const ECHO_SCAN = 20;
/** "Até devolver" não nasce de mensagem mais velha que isto (fila do bridge que reconectou). */
export const UNTIL_RETURNED_MAX_MESSAGE_AGE_MS = 2 * 60 * 60_000;
/** Mensagem do cliente mais velha que isto não é mais respondida na retomada: fica como pendência da equipe. */
export const HOLD_RESUME_MAX_AGE_MS = 12 * 60 * 60_000;
/** Frequência máxima de reescrita do `lastSeenAt` de um texto automático já confiável. */
const AUTO_TEXT_TOUCH_MS = 24 * 60 * 60_000;
/**
 * Validade de um texto automático aprendido, contada da última vez que a REGRA FORTE o marcou (usar a lista não renova,
 * senão um falso positivo digitado com frequência viveria para sempre). 30 dias: saudação e ausência de um número em
 * uso são remarcadas várias vezes por mês; trocado o texto ou aprendido por engano, some sozinho.
 */
export const AUTO_TEXT_TTL_MS = 30 * 24 * 60 * 60_000;
/** Marcações dentro da validade para o texto passar a ser ignorado: uma só pode ser um texto colado depressa. */
export const AUTO_TEXT_MIN_OCCURRENCES = 2;
/** Teto de textos apagados junto com o canal (são poucos por número: saudação, ausência e enganos). */
const AUTO_TEXT_DELETE_LIMIT = 500;

export function isAllowedReplyHold(value: ReplyHoldSetting): boolean {
  return value === "until_returned" || (HUMAN_REPLY_HOLD_MINUTES as readonly number[]).includes(value);
}

/** A conta ligou a espera? Valor inválido gravado por outra porta conta como desligado. */
export function isHumanHoldOn(org: Pick<Doc<"organizations">, "settings"> | null): boolean {
  const setting = org?.settings.aiConfig?.humanHold?.replyHoldMinutes;
  return setting !== undefined && isAllowedReplyHold(setting);
}

export type HumanHoldResult =
  | { held: true; until: number }
  | {
      held: false;
      reason:
        | "not_eligible" // nota interna, grupo, histórico importado, eco de outro app
        | "off"
        | "auto_reply"
        | "not_customer"
        | "known_auto_text"
        | "own_echo"
        | "other_pause"
        | "stale";
    };

const normalizeText = (content: string | undefined) => (content ?? "").replace(/\s+/g, " ").trim();

/** Hash do texto como o aparelho o manda (espaços colapsados). Vazio = sem hash. */
async function autoTextHash(content: string | undefined, contentType: string | undefined): Promise<string | null> {
  if ((contentType ?? "text") !== "text") return null;
  const text = normalizeText(content);
  return text ? await sha256Hex(text) : null;
}

async function findAutoText(ctx: MutationCtx, channelConfigId: Id<"channelConfigs">, hash: string) {
  return await ctx.db
    .query("deviceAutoTexts")
    .withIndex("by_channel_config_and_hash", (q) => q.eq("channelConfigId", channelConfigId).eq("hash", hash))
    .first();
}

/** Ensina um texto marcado pela regra forte. Vencido o registro, a contagem recomeça. */
async function learnAutoText(
  ctx: MutationCtx,
  row: { organizationId: Id<"organizations">; channelConfigId: Id<"channelConfigs">; hash: string },
  now: number
): Promise<void> {
  const known = await findAutoText(ctx, row.channelConfigId, row.hash);
  if (!known) {
    await ctx.db.insert("deviceAutoTexts", { ...row, lastSeenAt: now, occurrences: 1 });
    return;
  }
  const expired = now - known.lastSeenAt > AUTO_TEXT_TTL_MS;
  const occurrences = expired ? 1 : (known.occurrences ?? 1) + 1;
  const trusted = !expired && (known.occurrences ?? 1) >= AUTO_TEXT_MIN_OCCURRENCES;
  if (trusted && now - known.lastSeenAt <= AUTO_TEXT_TOUCH_MS) return;
  await ctx.db.patch(known._id, { lastSeenAt: now, occurrences: Math.min(occurrences, AUTO_TEXT_MIN_OCCURRENCES) });
}

/** Mensagem do aparelho com texto que o número já mandou sozinho (saudação/ausência aprendida e vigente). */
export async function isKnownAutoText(
  ctx: MutationCtx,
  channelConfigId: Id<"channelConfigs">,
  message: { content?: string; contentType?: string },
  now: number
): Promise<boolean> {
  const hash = await autoTextHash(message.content, message.contentType);
  return hash !== null && (await isTrustedAutoText(ctx, channelConfigId, hash, now));
}

async function isTrustedAutoText(
  ctx: MutationCtx,
  channelConfigId: Id<"channelConfigs">,
  hash: string,
  now: number
): Promise<boolean> {
  const known = await findAutoText(ctx, channelConfigId, hash);
  return !!known && now - known.lastSeenAt <= AUTO_TEXT_TTL_MS && (known.occurrences ?? 1) >= AUTO_TEXT_MIN_OCCURRENCES;
}

/** Os textos aprendidos pertencem ao NÚMERO: somem quando o canal é apagado (`channelConfigs`). */
export async function deleteDeviceAutoTexts(ctx: MutationCtx, channelConfigId: Id<"channelConfigs">): Promise<void> {
  const rows = await ctx.db
    .query("deviceAutoTexts")
    .withIndex("by_channel_config_and_hash", (q) => q.eq("channelConfigId", channelConfigId))
    .take(AUTO_TEXT_DELETE_LIMIT);
  for (const row of rows) await ctx.db.delete(row._id);
}

/** A mensagem do aparelho pode ser esta saída voltando? Texto: mesmo conteúdo. Mídia: mesmo tipo. */
function couldBeEchoOf(sent: Doc<"messages">, incoming: { content?: string; contentType?: string }): boolean {
  const incomingType = incoming.contentType ?? "text";
  const sentIsMedia = sent.contentType !== "text" || (sent.attachments?.length ?? 0) > 0;
  if (incomingType === "text") return !sentIsMedia && normalizeText(sent.content) === normalizeText(incoming.content);
  if (!sentIsMedia) return false;
  // Anexo em mensagem "text" sai como mídia; áudio que o bridge não converte sai como documento.
  return sent.contentType === incomingType || sent.contentType === "text" || (sent.contentType === "audio" && incomingType === "file");
}

/** Falha que aconteceu antes de qualquer envio: o cliente não recebeu, então não há eco. */
export function neverLeft(sent: Doc<"messages">): boolean {
  if (sent.deliveryStatus !== "failed") return false;
  const translation = sent.metadata?.translation as { status?: string } | undefined;
  return sent.metadata?.deliveryPreSend === true || translation?.status === "failed";
}

/**
 * Há saída do CRM, recente, que o gateway ainda não confirmou com `externalId`? Então o "fromMe" que chegou pode ser o
 * eco dela (corrida com `internalMarkDispatched`), e a IA se pausaria com a própria resposta.
 */
async function mayBeOwnEcho(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  now: number,
  incoming: { content?: string; contentType?: string }
): Promise<boolean> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) =>
      q.eq("conversationId", conversationId).gte("createdAt", now - ECHO_SUSPECT_WINDOW_MS)
    )
    .order("desc")
    .take(ECHO_SCAN);
  return recent.some(
    (m) =>
      m.direction === "outbound" &&
      !m.isInternal &&
      m.externalId === undefined &&
      m.metadata?.via !== "device" &&
      !neverLeft(m) &&
      couldBeEchoOf(m, incoming)
  );
}

export async function noteHumanReply(
  ctx: MutationCtx,
  args: {
    /** Conversa como o chamador a leu ANTES da mensagem (a pausa é relida aqui). */
    conversation: Pick<Doc<"conversations">, "_id" | "organizationId" | "kind" | "groupChatId" | "leadId">;
    via: "device" | "app";
    /** Instante da mensagem (aparelho: carimbo do WhatsApp). */
    at: number;
    /** Remetente (app). Ausente = aparelho. */
    senderMemberId?: Id<"teamMembers">;
    /** Número por onde a mensagem saiu (aparelho). */
    channelConfigId?: Id<"channelConfigs">;
    content?: string;
    contentType?: string;
    /** `metadata` da mensagem (aparelho): histórico importado, eco de outro app, automática. */
    metadata?: Record<string, unknown>;
    isInternal?: boolean;
    /** Lead já lido pelo chamador. */
    lead?: Pick<Doc<"leads">, "contactId"> | null;
  }
): Promise<HumanHoldResult> {
  // 1. Regras que não leem nada.
  const { organizationId } = args.conversation;
  if (args.isInternal === true) return { held: false, reason: "not_eligible" };
  if (args.conversation.kind === "group" || args.conversation.groupChatId !== undefined || !args.conversation.leadId) {
    return { held: false, reason: "not_eligible" };
  }
  const meta = args.metadata;
  if (meta && (meta.importedFromHistory === true || isOtherAppEcho(meta))) return { held: false, reason: "not_eligible" };

  // 2. A opção da conta. Ausente = sai sem escrever nada.
  const org = await ctx.db.get(organizationId);
  const setting = org?.settings.aiConfig?.humanHold?.replyHoldMinutes;
  // Valor inválido gravado por outra porta (`updateOrganization`) também é desligado.
  if (setting === undefined || !isAllowedReplyHold(setting)) return { held: false, reason: "off" };

  // Relida: o aceite de repasse (mesma transação) pode ter acabado de pausar.
  const conversation = await ctx.db.get(args.conversation._id);
  if (!conversation) return { held: false, reason: "not_eligible" };
  const now = Date.now();
  const channelConfigId = args.channelConfigId ?? conversation.channelConfigId;

  // Saudação/ausência: não pausa e ENSINA o texto (fora da janela da regra ela não seria reconhecida).
  if (isDeviceAutoReply({ metadata: meta })) {
    const hash = await autoTextHash(args.content, args.contentType);
    if (hash && channelConfigId) await learnAutoText(ctx, { organizationId, channelConfigId, hash }, now);
    return { held: false, reason: "auto_reply" };
  }

  // 3. Contato "não é cliente": a IA já não responde, não há o que segurar.
  const lead = args.lead ?? (await getLeadRef(ctx.db, conversation.leadId));
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  if (isOffBusiness(effectiveRelation(contact, conversation))) return { held: false, reason: "not_customer" };

  if (args.via === "device") {
    // 4. Texto automático já conhecido deste número.
    if (channelConfigId && (await isKnownAutoText(ctx, channelConfigId, args, now))) {
      return { held: false, reason: "known_auto_text" };
    }
    // 5. Suspeita de eco do próprio CRM.
    if (await mayBeOwnEcho(ctx, conversation._id, now, args)) return { held: false, reason: "own_echo" };
  }

  // 6. Pausa viva que não é da resposta: a de agente (`aiPausedByAgentId`) fica por baixo, com o prazo da pessoa à
  // parte; a de assumir, pausar e repasse não é encurtada nem rebatizada.
  const live = conversation.aiPausedUntil !== undefined && conversation.aiPausedUntil > now;
  const layered =
    live && (conversation.aiPausedByAgentId !== undefined || conversation.aiPauseInfo?.heldUntil !== undefined);
  if (live && !layered && !isPauseOwnedByReply(conversation)) return { held: false, reason: "other_pause" };
  const current = isHumanReplyHeld(conversation, now) ? conversation : null;
  const currentUntil = current ? (humanReplyHeldUntil(current) ?? 0) : 0;

  // 7. Mensagem atrasada: anterior a um "Devolver à IA", ou cuja espera já venceu.
  if (conversation.aiResumedAt !== undefined && args.at < conversation.aiResumedAt) return { held: false, reason: "stale" };
  if (setting === "until_returned" && now - args.at > UNTIL_RETURNED_MAX_MESSAGE_AGE_MS) {
    return { held: false, reason: "stale" };
  }
  const candidate = setting === "until_returned" ? Number.MAX_SAFE_INTEGER : args.at + setting * 60_000;
  const until = Math.max(currentUntil, candidate);
  if (!(until > now)) return { held: false, reason: "stale" };

  const previous = current?.aiPauseInfo;
  const newest = !previous || args.at >= previous.at;
  if (current && until === currentUntil && !newest) return { held: true, until };
  const info = newest
    ? {
        source: "human_reply" as const,
        via: args.via,
        at: args.at,
        ...(args.senderMemberId ? { byMemberId: args.senderMemberId } : {}),
      }
    : previous!;
  await ctx.db.patch(conversation._id, {
    ...(layered
      ? aiPauseFields(conversation.aiPausedUntil, conversation.aiPausedByAgentId, { ...info, heldUntil: until })
      : aiPauseFields(until, undefined, info)),
    updatedAt: now,
  });

  // Trilha só quando a espera COMEÇA; renovação a cada mensagem não vira linha de auditoria.
  if (!current) {
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "conversation",
      entityId: conversation._id,
      action: "update",
      ...(args.senderMemberId ? { actorId: args.senderMemberId } : {}),
      actorType: "human",
      changes: { after: { [layered ? "heldUntil" : "aiPausedUntil"]: until } },
      metadata: { conversationId: conversation._id, source: "human_reply", via: args.via },
      description: "IA em espera nesta conversa: a equipe respondeu",
      severity: "low",
      createdAt: now,
    });
  }
  return { held: true, until };
}

// ── O que conta como resposta ──

/**
 * Esta saída responde o cliente? Mais larga que `isRealHumanReply` de propósito: template, agendada, Telegram,
 * Copiloto, agente e a própria IA também responderam, e repetir a resposta é pior que deixar a pendência. Fica de fora
 * o que sai sozinho: saudação/ausência (marcada ou já aprendida), campanha, boas-vindas, aviso da agenda, comando de
 * teste e envio que nunca saiu.
 */
export async function answersCustomer(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  message: Doc<"messages">,
  now: number
): Promise<boolean> {
  const meta = (message.metadata ?? {}) as Record<string, unknown>;
  if (isDeviceAutoReply({ metadata: meta }) || neverLeft(message)) return false;
  if (meta.campaign !== undefined || meta.inboundWelcome !== undefined || meta.testCommand === true) return false;
  const notice = meta.schedNotice as { event?: string } | undefined;
  if (notice && notice.event !== "presence_confirmed") return false;
  if (meta.via === "device" && conversation.channelConfigId) {
    if (await isKnownAutoText(ctx, conversation.channelConfigId, message, now)) return false;
  }
  return true;
}

/**
 * A saída veio depois da pergunta? `createdAt` sozinho não basta: o inbound leva a hora em que o servidor o gravou e a
 * mensagem do celular, o carimbo do WhatsApp. Vale também a GRAVADA depois do inbound (menos histórico importado) e,
 * na ordem inversa, a do celular até `AUTO_REPLY_CLOCK_SKEW_MS` antes dele.
 */
export function cameAfter(reply: Doc<"messages">, inbound: Doc<"messages">): boolean {
  if (reply.createdAt >= inbound.createdAt) return true;
  if (reply.metadata?.importedFromHistory === true) return false;
  if (reply._creationTime > inbound._creationTime) return true;
  return reply.metadata?.via === "device" && inbound.createdAt - reply.createdAt <= AUTO_REPLY_CLOCK_SKEW_MS;
}

// ── Retomada no vencimento (o job é `humanHold.internalWake`) ──

/** Grava o instante no runtime e agenda o job. O job anterior, se houver, vira no-op (o instante não bate mais). */
export async function scheduleHumanHoldWake(
  ctx: MutationCtx,
  conversation: Pick<Doc<"conversations">, "_id" | "organizationId">,
  at: number,
  opts?: {
    /** "Voltar agora" fora do horário: o job confere que ninguém mexeu na conversa desde então. */
    resumedAt?: number;
    runtime?: ConversationRuntime | null;
  }
): Promise<void> {
  await upsertRuntime(
    ctx,
    { organizationId: conversation.organizationId, conversationId: conversation._id },
    { humanHoldWakeAt: at },
    opts?.runtime
  );
  await ctx.scheduler.runAfter(Math.max(0, at - Date.now()), internal.humanHold.internalWake, {
    conversationId: conversation._id,
    wakeAt: at,
    ...(opts?.resumedAt !== undefined ? { resumedAt: opts.resumedAt } : {}),
  });
}

/**
 * O turno do cliente foi pulado por pausa: se a pausa é uma espera por resposta humana COM PRAZO, arma o despertar.
 * "Até devolver" e pausa de agente por baixo não armam (no vencimento a IA seguiria pausada). NÃO consulta a opção da
 * conta: desligá-la não apaga esperas vivas, e quem escreve durante elas também precisa de retomada. Sem espera viva
 * (conta que nunca ligou a opção) sai antes de qualquer leitura.
 */
export async function armHumanHoldWake(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; now: number }
): Promise<void> {
  const { conversation, now } = args;
  if (!isHumanReplyHeld(conversation, now) || !isPauseOwnedByReply(conversation)) return;
  const until = conversation.aiPausedUntil!;
  if (until >= Number.MAX_SAFE_INTEGER) return;
  const runtime = await getRuntime(ctx, conversation._id);
  const armed = runtime?.humanHoldWakeAt;
  // Já há um que dispara até o vencimento (ele rearma se precisar). Um mais TARDIO (abertura do expediente) é trocado.
  if (armed !== undefined && armed > now && armed <= until) return;
  await scheduleHumanHoldWake(ctx, conversation, until, { runtime });
}
