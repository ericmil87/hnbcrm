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
 */
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { isOtherAppEcho } from "./attendantClassify";
import { sha256Hex } from "./auditText";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { aiPauseFields, isHumanReplyHeld } from "./conversationAiMode";
import { isDeviceAutoReply } from "./deviceAutoReply";
import { getLeadRef } from "./leadRef";

/** Valores de "espera ao responder" além de "até alguém devolver" (minutos). */
export const HUMAN_REPLY_HOLD_MINUTES = [15, 30, 60, 120] as const;
export type ReplyHoldSetting = number | "until_returned";

/** Saída do CRM sem `externalId` há menos que isto = a mensagem do aparelho pode ser o eco dela. */
export const ECHO_SUSPECT_WINDOW_MS = 2 * 60_000;
/** Quantas mensagens recentes a suspeita de eco olha. */
const ECHO_SCAN = 20;
/** "Até devolver" não nasce de mensagem mais velha que isto (fila do bridge que reconectou). */
export const UNTIL_RETURNED_MAX_MESSAGE_AGE_MS = 2 * 60 * 60_000;
/** Frequência máxima de reescrita do `lastSeenAt` de um texto automático conhecido. */
const AUTO_TEXT_TOUCH_MS = 24 * 60 * 60_000;

export function isAllowedReplyHold(value: ReplyHoldSetting): boolean {
  return value === "until_returned" || (HUMAN_REPLY_HOLD_MINUTES as readonly number[]).includes(value);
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

/** Hash do texto como o aparelho o manda (espaços colapsados). Vazio = sem hash. */
async function autoTextHash(content: string | undefined, contentType: string | undefined): Promise<string | null> {
  if ((contentType ?? "text") !== "text") return null;
  const text = (content ?? "").replace(/\s+/g, " ").trim();
  return text ? await sha256Hex(text) : null;
}

async function findAutoText(ctx: MutationCtx, channelConfigId: Id<"channelConfigs">, hash: string) {
  return await ctx.db
    .query("deviceAutoTexts")
    .withIndex("by_channel_config_and_hash", (q) => q.eq("channelConfigId", channelConfigId).eq("hash", hash))
    .first();
}

/**
 * Há saída do CRM, recente, que o gateway ainda não confirmou com `externalId`? Então o "fromMe" que chegou pode ser o
 * eco dela (corrida com `internalMarkDispatched`), e a IA se pausaria com a própria resposta.
 */
async function mayBeOwnEcho(ctx: MutationCtx, conversationId: Id<"conversations">, now: number): Promise<boolean> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) =>
      q.eq("conversationId", conversationId).gte("createdAt", now - ECHO_SUSPECT_WINDOW_MS)
    )
    .order("desc")
    .take(ECHO_SCAN);
  return recent.some(
    (m) => m.direction === "outbound" && !m.isInternal && m.externalId === undefined && m.metadata?.via !== "device"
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
  if (setting === undefined) return { held: false, reason: "off" };

  // Relida: o aceite de repasse (mesma transação) pode ter acabado de pausar.
  const conversation = await ctx.db.get(args.conversation._id);
  if (!conversation) return { held: false, reason: "not_eligible" };
  const now = Date.now();
  const channelConfigId = args.channelConfigId ?? conversation.channelConfigId;

  // Saudação/ausência: não pausa e ENSINA o texto (fora da janela da regra ela não seria reconhecida).
  if (isDeviceAutoReply({ metadata: meta })) {
    const hash = await autoTextHash(args.content, args.contentType);
    if (hash && channelConfigId) {
      const known = await findAutoText(ctx, channelConfigId, hash);
      if (!known) await ctx.db.insert("deviceAutoTexts", { organizationId, channelConfigId, hash, lastSeenAt: now });
      else if (now - known.lastSeenAt > AUTO_TEXT_TOUCH_MS) await ctx.db.patch(known._id, { lastSeenAt: now });
    }
    return { held: false, reason: "auto_reply" };
  }

  // 3. Contato "não é cliente": a IA já não responde, não há o que segurar.
  const lead = args.lead ?? (await getLeadRef(ctx.db, conversation.leadId));
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  if (isOffBusiness(effectiveRelation(contact, conversation))) return { held: false, reason: "not_customer" };

  if (args.via === "device") {
    // 4. Texto automático já conhecido deste número.
    const hash = await autoTextHash(args.content, args.contentType);
    if (hash && channelConfigId && (await findAutoText(ctx, channelConfigId, hash))) {
      return { held: false, reason: "known_auto_text" };
    }
    // 5. Suspeita de eco do próprio CRM.
    if (await mayBeOwnEcho(ctx, conversation._id, now)) return { held: false, reason: "own_echo" };
  }

  // 6. Pausa viva de outra origem (assumir, pausar, repasse): não encurta nem rebatiza.
  const current = isHumanReplyHeld(conversation, now) ? conversation : null;
  if (!current && conversation.aiPausedUntil !== undefined && conversation.aiPausedUntil > now) {
    return { held: false, reason: "other_pause" };
  }

  // 7. Mensagem atrasada: anterior a um "Devolver à IA", ou cuja espera já venceu.
  if (conversation.aiResumedAt !== undefined && args.at < conversation.aiResumedAt) return { held: false, reason: "stale" };
  if (setting === "until_returned" && now - args.at > UNTIL_RETURNED_MAX_MESSAGE_AGE_MS) {
    return { held: false, reason: "stale" };
  }
  const candidate = setting === "until_returned" ? Number.MAX_SAFE_INTEGER : args.at + setting * 60_000;
  const until = Math.max(current?.aiPausedUntil ?? 0, candidate);
  // Cobre também valor inválido gravado por fora do core (negativo, NaN).
  if (!(until > now)) return { held: false, reason: "stale" };

  const previous = current?.aiPauseInfo;
  const newest = !previous || args.at >= previous.at;
  if (current && until === current.aiPausedUntil && !newest) return { held: true, until };
  const info = newest
    ? {
        source: "human_reply" as const,
        via: args.via,
        at: args.at,
        ...(args.senderMemberId ? { byMemberId: args.senderMemberId } : {}),
      }
    : previous;
  await ctx.db.patch(conversation._id, { ...aiPauseFields(until, undefined, info), updatedAt: now });

  // Trilha só quando a espera COMEÇA; renovação a cada mensagem não vira linha de auditoria.
  if (!current) {
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "conversation",
      entityId: conversation._id,
      action: "update",
      ...(args.senderMemberId ? { actorId: args.senderMemberId } : {}),
      actorType: "human",
      changes: { after: { aiPausedUntil: until } },
      metadata: { conversationId: conversation._id, source: "human_reply", via: args.via },
      description: "IA em espera nesta conversa: a equipe respondeu",
      severity: "low",
      createdAt: now,
    });
  }
  return { held: true, until };
}
