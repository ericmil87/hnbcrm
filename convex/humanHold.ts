/**
 * Retomada da IA depois da espera por resposta humana (`lib/humanHold.ts`): o despertar do vencimento e o
 * "Voltar agora". Nenhum caminho de envio próprio: o que volta à IA passa por `internalEnqueueFromInbound`, o turno
 * reativo de sempre (modo, tetos, anti-robô, opt-out, debounce e re-checagem no commit).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { findAttendantForConversation } from "./attendant";
import { setAiPausedCore } from "./conversations";
import { resolveConversationChannelConfig } from "./lib/channelResolve";
import { isWithinSchedule, nextOpening } from "./lib/agentSchedule";
import { latestReactiveQueueItem } from "./lib/aiStateQueue";
import { requirePermission } from "./lib/auth";
import { humanReplyHeldUntil, isAiPaused, isHumanReplyHeld, isPauseOwnedByReply } from "./lib/conversationAiMode";
import { clearRuntimeField, getRuntime } from "./lib/conversationRuntime";
import { isDeviceAutoReply } from "./lib/deviceAutoReply";
import { HOLD_RESUME_MAX_AGE_MS, isKnownAutoText, neverLeft, scheduleHumanHoldWake } from "./lib/humanHold";
import { getLeadRef } from "./lib/leadRef";
import { assertConversationAccess } from "./lib/memberScopeDb";

/** Mensagens recentes olhadas para achar o último inbound e o que saiu depois dele. */
const ANSWER_SCAN = 30;
/** Motivos de item `skipped` que significam "o cliente ainda espera por causa da pausa". */
const WAITING_REASONS = new Set(["ia_pausada", "fora_do_horario"]);

export type ResumeOutcome = "queued" | "at_opening" | "none";

/**
 * Esta saída responde o cliente? Mais larga que `isRealHumanReply` de propósito: template, agendada, Telegram,
 * Copiloto, agente e a própria IA também responderam, e repetir a resposta é pior que deixar a pendência. Fica de fora
 * o que sai sozinho: saudação/ausência (marcada ou já aprendida), campanha, boas-vindas, aviso da agenda, comando de
 * teste e envio que nunca saiu.
 */
async function answersCustomer(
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
 * A mensagem do cliente que a pausa deixou sem resposta, ou `null`. Exige o rastro `skipped` dela na fila: é a prova
 * de que passou pelo enqueue da IA (fica de fora o que nunca iria a ela: entrada de agente pela REST, "sim" que
 * confirmou presença, palavra-chave de repasse, histórico) e de que nenhum turno a tratou.
 */
async function waitingCustomerMessage(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  now: number
): Promise<Doc<"messages"> | null> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id))
    .order("desc")
    .take(ANSWER_SCAN);
  const inbound = recent.find((m) => m.direction === "inbound" && m.senderType === "contact" && !m.isInternal);
  if (!inbound || now - inbound.createdAt > HOLD_RESUME_MAX_AGE_MS) return null;
  for (const message of recent) {
    if (message.direction !== "outbound" || message.isInternal || message.createdAt < inbound.createdAt) continue;
    if (await answersCustomer(ctx, conversation, message, now)) return null;
  }
  const item = await latestReactiveQueueItem(ctx.db, conversation._id);
  if (!item || item.status !== "skipped" || item.triggerMessageId !== inbound._id) return null;
  return WAITING_REASONS.has(item.error ?? "") ? inbound : null;
}

/** Devolve à IA o cliente que ficou esperando: agora, na abertura do expediente, ou não devolve. */
async function resumeWaitingCustomer(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  now: number,
  resumedAt?: number
): Promise<ResumeOutcome> {
  const done = async (outcome: ResumeOutcome) => {
    await clearRuntimeField(ctx, conversation._id, "humanHoldWakeAt");
    return outcome;
  };
  const inbound = await waitingCustomerMessage(ctx, conversation, now);
  if (!inbound) return await done("none");

  const org = await ctx.db.get(conversation.organizationId);
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const channelConfig = await resolveConversationChannelConfig(ctx, conversation);
  const agent = await findAttendantForConversation(ctx, org, conversation, lead, channelConfig);
  if (!agent) return await done("none");

  const schedule = agent.agentProfile?.schedule;
  if (!isWithinSchedule(schedule, now)) {
    const opening = nextOpening(schedule, now);
    // Agenda que nunca abre, ou abertura tarde demais para aquela mensagem: fica a pendência.
    if (opening <= now || opening - inbound.createdAt > HOLD_RESUME_MAX_AGE_MS) return await done("none");
    await scheduleHumanHoldWake(ctx, conversation, opening, { resumedAt });
    return "at_opening";
  }

  await ctx.scheduler.runAfter(0, internal.attendant.internalEnqueueFromInbound, { messageId: inbound._id });
  return await done("queued");
}

/** O despertar armado para o vencimento da espera. Relê tudo: entre o agendamento e agora qualquer coisa mudou. */
export const internalWake = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    wakeAt: v.number(),
    resumedAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const runtime = await getRuntime(ctx, args.conversationId);
    // Substituído por outro despertar, ou já resolvido ("Voltar agora").
    if (runtime?.humanHoldWakeAt !== args.wakeAt) return null;
    const conversation = await ctx.db.get(args.conversationId);
    const stop = async () => {
      await clearRuntimeField(ctx, args.conversationId, "humanHoldWakeAt");
      return null;
    };
    if (!conversation || conversation.kind === "group" || conversation.archivedAt !== undefined) return await stop();

    const now = Date.now();
    if (isHumanReplyHeld(conversation, now)) {
      // Renovada: novo prazo. "Até devolver" ou pausa de agente por baixo não têm o que esperar.
      const until = humanReplyHeldUntil(conversation)!;
      if (!isPauseOwnedByReply(conversation) || until >= Number.MAX_SAFE_INTEGER) return await stop();
      await scheduleHumanHoldWake(ctx, conversation, until, { runtime });
      return null;
    }
    // Outra pausa viva (assumida, repasse, pessoa, agente): não é desta porta devolver nada.
    if (isAiPaused(conversation.aiPausedUntil, now)) return await stop();
    // Alguém decidiu sobre a conversa depois da espera ("Devolver à IA", retomada, assumir e devolver): a marca sumiu
    // ou a retomada é outra.
    const superseded =
      args.resumedAt !== undefined
        ? conversation.aiResumedAt !== args.resumedAt
        : conversation.aiPauseInfo === undefined;
    if (superseded) return await stop();

    await resumeWaitingCustomer(ctx, conversation, now, args.resumedAt);
    return null;
  },
});

/**
 * "Voltar agora": encerra a espera por resposta humana desta conversa e devolve à IA o cliente que ficou sem resposta.
 * Só desfaz a espera; pausa de "Assumir", repasse, pessoa ou agente é recusada ("Devolver à IA" é o caminho).
 */
export const resumeAiNow = mutation({
  args: { conversationId: v.id("conversations") },
  returns: v.object({
    pending: v.union(v.literal("queued"), v.literal("at_opening"), v.literal("none")),
    // O lead está com uma pessoa: a espera saiu, mas o Atendente não responde enquanto o lead for dela.
    leadHeldByPerson: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new Error("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);

    const now = Date.now();
    const lead = await getLeadRef(ctx.db, conversation.leadId);
    const owner = lead?.assignedTo ? await ctx.db.get(lead.assignedTo) : null;
    const leadHeldByPerson = owner?.type === "human";
    // A espera venceu entre a tela e o clique: nada a desfazer.
    if (!isAiPaused(conversation.aiPausedUntil, now)) return { pending: "none" as const, leadHeldByPerson };
    if (!isHumanReplyHeld(conversation, now)) {
      throw new ConvexError("A IA não está pausada por uma resposta da equipe nesta conversa: use \"Devolver à IA\"");
    }
    if (!isPauseOwnedByReply(conversation)) {
      throw new ConvexError("A IA também está pausada pelo agente de integração nesta conversa: use \"Devolver à IA\"");
    }

    await setAiPausedCore(ctx, { conversation, member, paused: false });
    await ctx.db.insert("auditLogs", {
      organizationId: conversation.organizationId,
      entityType: "conversation",
      entityId: conversation._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before: { heldUntil: conversation.aiPausedUntil }, after: { heldUntil: null } },
      metadata: { conversationId: conversation._id, source: "human_reply", resumedNow: true },
      description: "Encerrou a espera: a IA voltou a atender nesta conversa",
      severity: "low",
      createdAt: now,
    });

    const resumed = (await ctx.db.get(conversation._id))!;
    const pending = await resumeWaitingCustomer(ctx, resumed, now, resumed.aiResumedAt);
    return { pending, leadHeldByPerson };
  },
});
