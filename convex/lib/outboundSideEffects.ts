/**
 * Side effects compartilhados de mensagem outbound (forwardMessage e o commit
 * transacional do atendente IA): bump de conversa + lead, activity,
 * webhook message.sent e agendamento do dispatch WhatsApp. A row da mensagem
 * (e o link de anexos) é inserida pelo chamador antes.
 *
 * Vive em lib/ (não em conversations.ts) para evitar ciclo de módulos:
 * attendant.ts precisa disto E conversations.ts agenda internal.attendant.* —
 * um import attendant→conversations degradaria a inferência de tipos da API.
 */
import { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { Doc, Id } from "../_generated/dataModel";
import { scheduleOutboundDispatch } from "./outboundDispatch";
import { getLeadRef } from "./leadRef";
import { firstResponsePatch } from "./conversationTiming";
import { lastMessagePatchForId } from "./conversationListFields";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { maybeAcceptHandoffOnReply } from "./handoffOnReply";
import { noteHumanReply } from "./humanHold";
import { metricsOutboundPatch, outboundAuthor } from "./metricsHooks";
import { firstReplyPatch } from "./leadAssign";
import { leadContactPatch, outboundContactStamp, type OutboundContact } from "./leadContact";

export async function applyOutboundMessageSideEffects(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    messageId: Id<"messages">;
    now: number;
    activityContent?: string;
    /** Mensagem digitada/escolhida por um humano agora (só `forwardMessage`); automação nunca passa. */
    humanReply?: boolean;
    /**
     * OBRIGATÓRIO: o que esta saída conta no carimbo de contato do lead (`lib/leadContact.ts`). `human` = pessoa da
     * equipe; `ai` = texto da IA (resposta, rascunho aprovado, follow-up, agente pela API); `automated` = campanha,
     * boas-vindas; `none` = nada a carimbar (grupo, comando de teste). Guard: `leadContactPort.test.ts`.
     */
    contact: OutboundContact;
    /** Primeira mensagem de uma resposta em balões: quantas mensagens a resposta tem (campo `parts` do `message.sent`). */
    replyParts?: number;
    /** Balão 2 em diante da MESMA resposta: vai ao canal, sem atividade nem `message.sent` próprios (a métrica sai por `countsForMetrics`). */
    continuation?: boolean;
    /**
     * Só o crédito por pessoa (`metricsMemberDaily`): `false` nas mensagens 2 em diante de UM ato de envio (produtos
     * do catálogo). Atividade, `message.sent` e `metricsDaily` seguem por mensagem.
     */
    creditMember?: boolean;
  }
): Promise<void> {
  const { conversation, member, messageId, now } = args;
  const actorType = member.type === "ai" ? "ai" : "human";

  await ctx.db.patch(conversation._id, {
    lastMessageAt: now,
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    // Respondido: some o "volta para a IA às HH:MM" (`lib/assumeIdle`; o despertar relê e se encerra sozinho).
    ...(args.contact === "human" || args.contact === "ai" ? { aiAutoReturnAt: undefined } : {}),
    ...firstResponsePatch(conversation, actorType, now),
    // Prévia da lista (fase 4c) — a mensagem já foi inserida pelo chamador.
    ...(await lastMessagePatchForId(ctx, conversation, messageId)),
    ...(await metricsOutboundPatch(ctx, { conversation, senderType: actorType, at: now, messageId, author: args.contact === "human" && !args.continuation && args.creditMember !== false ? outboundAuthor(member) : null })),
  });

  // Conversa de GRUPO não tem lead (v0.57): o bump de atividade e a activity
  // mais abaixo simplesmente não acontecem. Tudo o mais — webhook, dispatch —
  // é idêntico ao 1:1.
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead) {
    const stamp = outboundContactStamp(args.contact, now);
    await ctx.db.patch(lead._id, {
      lastActivityAt: now,
      updatedAt: now,
      conversationStatus: "active",
      // Carimbo de contato no MESMO patch (porta `lib/leadContact.ts`; só os campos que crescem).
      ...(stamp ? leadContactPatch(lead, stamp) : {}),
      ...(await firstReplyPatch(ctx, { lead, at: now, author: args.contact === "human" ? outboundAuthor(member) : null })),
    });
  }

  // Sem auditLog de "message create" (perf Convex I/O, onda 2): era uma linha
  // `severity:"low"` por mensagem enviada, duplicando a `activities` abaixo.
  // A trilha do envio fica na `activities` (1 a 1), na própria `messages` e no
  // webhook `message.sent`/`group.message.sent`.
  // `activities.leadId` é obrigatório e a timeline é do LEAD — numa sala de
  // grupo não há onde pendurar o evento (a linha do tempo do grupo vive em
  // `groupChats.timeline`). A própria linha de `messages` (+ webhook) registra o envio.
  if (lead && !args.continuation) {
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: lead._id,
      type: "message_sent",
      actorId: member._id,
      actorType,
      content: args.activityContent ?? `Message forwarded via ${conversation.channel}`,
      metadata: { conversationId: conversation._id },
      createdAt: now,
    });
  }

  // Evento PRÓPRIO para sala de grupo, simétrico ao `group.message.received`
  // do ingest. `message.sent` sempre carregou `leadId`; um consumidor que o usa
  // como chave estrangeira não pode começar a receber eventos sem lead por
  // causa de uma publicação programada (review de correção nº 23).
  if (!args.continuation) {
    await scheduleWebhookEvent(ctx, {
      organizationId: conversation.organizationId,
      event: conversation.kind === "group" ? "group.message.sent" : "message.sent",
      payload: {
        messageId,
        conversationId: conversation._id,
        // Ausente numa conversa de grupo — consumidores do 1:1 não mudam.
        ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
        ...(conversation.kind === "group" ? { kind: "group" } : {}),
        channel: conversation.channel,
        senderType: actorType,
        senderId: member._id,
        ...(args.replyParts !== undefined && args.replyParts > 1 ? { parts: args.replyParts } : {}),
      },
    });
  }

  await scheduleOutboundDispatch(ctx, conversation, messageId);

  if (args.humanReply && member.type === "human") await maybeAcceptHandoffOnReply(ctx, { conversation, via: "reply_app", at: now, senderMemberId: member._id, lead });
  // Resposta humana: a IA espera (opção da conta; regra em lib/humanHold). Depois do aceite: pausa dele não encurta.
  if (args.humanReply && member.type === "human") await noteHumanReply(ctx, { conversation, via: "app", at: now, senderMemberId: member._id, lead });
}
