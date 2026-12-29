/**
 * Retomada da IA depois da espera por resposta humana (`lib/humanHold.ts`): o despertar do vencimento e o
 * "Voltar agora". Nenhum caminho de envio próprio: o que volta à IA passa por `internalEnqueueFromInbound`, o turno
 * reativo de sempre (modo, tetos, anti-robô, opt-out, debounce e re-checagem no commit).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { countAiReplies, evaluateEligibility, findAttendantForConversation, lastInboundIsStandby } from "./attendant";
import { setAiPausedCore } from "./conversations";
import { resolveConversationChannelConfig, transportOf } from "./lib/channelResolve";
import { orgAiActive } from "./lib/agentSecurity";
import { isWithinSchedule, nextOpening } from "./lib/agentSchedule";
import { requirePermission } from "./lib/auth";
import { humanReplyHeldUntil, isAiPaused, isHumanReplyHeld, isPauseOwnedByReply } from "./lib/conversationAiMode";
import { clearRuntimeField, getRuntime } from "./lib/conversationRuntime";
import { AUTO_REPLY_CLOCK_SKEW_MS, isDeviceAutoReply } from "./lib/deviceAutoReply";
import { resolveEntitlements } from "./lib/entitlements";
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
 * A saída veio depois da pergunta? `createdAt` sozinho não basta: o inbound leva a hora em que o servidor o gravou e a
 * mensagem do celular, o carimbo do WhatsApp. Vale também a GRAVADA depois do inbound (menos histórico importado) e,
 * na ordem inversa, a do celular até `AUTO_REPLY_CLOCK_SKEW_MS` antes dele.
 */
function cameAfter(reply: Doc<"messages">, inbound: Doc<"messages">): boolean {
  if (reply.createdAt >= inbound.createdAt) return true;
  if (reply.metadata?.importedFromHistory === true) return false;
  if (reply._creationTime > inbound._creationTime) return true;
  return reply.metadata?.via === "device" && inbound.createdAt - reply.createdAt <= AUTO_REPLY_CLOCK_SKEW_MS;
}

/** Status que mostram que um turno ainda vai tratar, está tratando ou já tratou a mensagem. */
const HANDLING_STATUSES = ["pending", "processing", "done"] as const;

/**
 * Algum turno reativo pulou ESTA mensagem por causa da espera, e nenhum outro a tratou? Itens com `origin` (coach,
 * devolução, follow-up) e itens de outras mensagens não contam: numa rajada, o pós-turno recria o item de uma
 * mensagem anterior, que fica mais novo que o da última.
 */
async function skippedByTheHold(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  messageId: Id<"messages">
): Promise<boolean> {
  const itemsOf = async (status: (typeof HANDLING_STATUSES)[number] | "skipped") => {
    const rows = await ctx.db
      .query("aiReplyQueue")
      .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", status))
      .order("desc")
      .take(100);
    return rows.filter((item) => item.origin === undefined && item.triggerMessageId === messageId);
  };
  if (!(await itemsOf("skipped")).some((item) => WAITING_REASONS.has(item.error ?? ""))) return false;
  for (const status of HANDLING_STATUSES) {
    if ((await itemsOf(status)).length > 0) return false;
  }
  return true;
}

/**
 * A mensagem do cliente que a pausa deixou sem resposta, ou `null`. Exige o rastro `skipped` dela na fila: é a prova
 * de que passou pelo enqueue da IA (fica de fora o que nunca iria a ela: entrada de agente pela REST, "sim" que
 * confirmou presença, palavra-chave de repasse, histórico).
 */
async function waitingCustomerMessage(
  ctx: MutationCtx,
  conversation: Doc<"conversations">
): Promise<Doc<"messages"> | null> {
  const now = Date.now();
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id))
    .order("desc")
    .take(ANSWER_SCAN);
  const inbound = recent.find((m) => m.direction === "inbound" && m.senderType === "contact" && !m.isInternal);
  if (!inbound) return null;
  for (const message of recent) {
    if (message.direction !== "outbound" || message.isInternal || !cameAfter(message, inbound)) continue;
    if (await answersCustomer(ctx, conversation, message, now)) return null;
  }
  return (await skippedByTheHold(ctx, conversation._id, inbound._id)) ? inbound : null;
}

/**
 * Por que o turno reativo recusaria a mensagem em `at` (agora, ou a abertura do expediente), com os códigos da
 * elegibilidade. `null` = tem chance de resposta. Teto de gastos e franquia só são decididos no claim.
 */
async function replyBlockReason(
  ctx: MutationCtx,
  args: {
    org: Doc<"organizations">;
    agent: Doc<"teamMembers">;
    conversation: Doc<"conversations">;
    lead: Doc<"leads"> | null;
    channelConfig: Doc<"channelConfigs"> | null;
    at: number;
  }
): Promise<string | null> {
  const { org, agent, conversation, lead, channelConfig, at } = args;
  if (!lead) return "sem_atendente";
  const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
  const transport = transportOf(channelConfig);
  const counts = await countAiReplies(ctx, conversation._id, at);
  const eligibility = evaluateEligibility({
    org,
    // O horário é tratado por quem chama (`at` já é um instante dentro dele).
    agent: { ...agent, agentProfile: { ...agent.agentProfile!, schedule: undefined } },
    conversation,
    lead,
    contact,
    channelProvider: transport,
    lastInboundStandby: await lastInboundIsStandby(ctx, conversation, transport),
    aiReplyCountConversation: counts.total,
    aiReplyCountLastHour: counts.lastHour,
    now: at,
  });
  if (!eligibility.ok) return eligibility.reason;
  if (agent.agentProfile?.mode === "classify") return "modo_so_classificar";
  return resolveEntitlements(org, at).aiAllowed ? null : "plano_inativo";
}

/**
 * Devolve à IA o cliente que ficou esperando: agora, na abertura do expediente, ou não devolve. Com `explain`
 * ("Voltar agora") a elegibilidade é avaliada antes: nada é prometido nem enfileirado se a IA não for responder. O
 * despertar enfileira direto, e a recusa vira o motivo do chip "IA em espera".
 */
async function resumeWaitingCustomer(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  opts: { resumedAt?: number; explain?: boolean }
): Promise<{ pending: ResumeOutcome; blockedReason?: string }> {
  const now = Date.now();
  const done = async (pending: ResumeOutcome, blockedReason?: string) => {
    await clearRuntimeField(ctx, conversation._id, "humanHoldWakeAt");
    return { pending, ...(blockedReason !== undefined ? { blockedReason } : {}) };
  };
  const inbound = await waitingCustomerMessage(ctx, conversation);
  if (!inbound) return await done("none");
  if (now - inbound.createdAt > HOLD_RESUME_MAX_AGE_MS) return await done("none", "too_old");

  const org = await ctx.db.get(conversation.organizationId);
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const channelConfig = await resolveConversationChannelConfig(ctx, conversation);
  const agent = await findAttendantForConversation(ctx, org, conversation, lead, channelConfig);
  if (!org || !agent) return await done("none", orgAiActive(org) ? "sem_atendente" : "ia_desativada");

  const schedule = agent.agentProfile?.schedule;
  const open = isWithinSchedule(schedule, now);
  const at = open ? now : nextOpening(schedule, now);
  // Agenda que nunca abre.
  if (!open && at <= now) return await done("none", "fora_do_horario");
  // Abertura tarde demais para aquela mensagem: fica a pendência.
  if (at - inbound.createdAt > HOLD_RESUME_MAX_AGE_MS) return await done("none", "too_old");
  if (opts.explain) {
    const blocked = await replyBlockReason(ctx, { org, agent, conversation, lead, channelConfig, at });
    if (blocked) return await done("none", blocked);
  }

  if (!open) {
    await scheduleHumanHoldWake(ctx, conversation, at, { resumedAt: opts.resumedAt });
    return { pending: "at_opening" };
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

    await resumeWaitingCustomer(ctx, conversation, { resumedAt: args.resumedAt });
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
    // A IA vai responder o cliente que estava esperando (agora ou na abertura)?
    willReply: v.boolean(),
    // Só quando havia cliente esperando e a IA NÃO vai responder: código de `evaluateEligibility` (ou `too_old`,
    // `modo_so_classificar`, `plano_inativo`). Ausente com `willReply: false` = ninguém esperando.
    blockedReason: v.optional(v.string()),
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
    if (!isAiPaused(conversation.aiPausedUntil, now)) {
      return { pending: "none" as const, leadHeldByPerson, willReply: false };
    }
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
    const result = await resumeWaitingCustomer(ctx, resumed, { resumedAt: resumed.aiResumedAt, explain: true });
    return { ...result, leadHeldByPerson, willReply: result.pending !== "none" };
  },
});
