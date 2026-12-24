/**
 * Rede do repasse de fechamento de pedido: o repasse foi criado e o turno morreu antes de responder. A nova tentativa da fila para
 * em `handoff_pendente`, e o cliente ficaria sem nada. `CatalogTurn.armReply` deixa a resposta pronta aqui; ela só sai se o turno
 * terminou mudo, pelos commits do atendente.
 *
 * Arquivo próprio porque usa `evaluateEligibility` (`attendant.ts`), que `attendantCatalog.ts` não pode importar (ciclo).
 */
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { evaluateEligibility, formatReplyForTransport, lastInboundIsStandby } from "./attendant";
import { aiOnHold } from "./attendantCatalog";
import { closeDeadQueueItem, QUEUE_PROCESSING_DEAD_MS, QUEUE_ZOMBIE_REASON } from "./lib/aiQueueZombies";
import { catalogSettingsOf } from "./lib/catalogSettings";
import { resolveConversationChannelConfig, transportOf } from "./lib/channelResolve";
import { getAiTurnLock, releaseAiTurnLock, upsertRuntime } from "./lib/conversationRuntime";
import { resolveEntitlements } from "./lib/entitlements";
import { modulesOf } from "./lib/orgModules";

const replyArgs = {
  conversationId: v.id("conversations"),
  agentMemberId: v.id("teamMembers"),
  agentRunId: v.id("agentRuns"),
  runStartedAt: v.number(),
  suggest: v.boolean(),
  text: v.string(),
  needsDisclosure: v.boolean(),
  disclosure: v.string(),
};
const HANDOFF_REPLY_CHECK_MS = 20_000;

/** Marca a resposta de fechamento para sair se o turno não responder. */
export const internalArm = internalMutation({
  args: replyArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const item = await ctx.db
      .query("aiReplyQueue")
      .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", args.conversationId).eq("status", "processing"))
      .first();
    // Turno pedido por uma pessoa: ela está na conversa e vê a falha.
    if (!item || item.origin !== undefined) return null;
    await ctx.scheduler.runAfter(HANDOFF_REPLY_CHECK_MS, internal.catalogHandoffReply.internalSend, { ...args, queueItemId: item._id });
    return null;
  },
});

/**
 * Por que a resposta não pode mais sair; `null` = pode. Passaram de segundos a minutos desde o repasse, e com `allowPendingHandoff`
 * o commit para de conferir no repasse aberto. Aqui a cadeia do turno normal roda inteira, com o repasse neutralizado, e vale
 * também para o rascunho, cujo commit só olha a pausa.
 */
async function blockedNow(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  args: { agentMemberId: Doc<"teamMembers">["_id"]; runStartedAt: number },
  now: number
): Promise<string | null> {
  const org = await ctx.db.get(conversation.organizationId);
  if (!org || modulesOf(org).catalog !== true || !catalogSettingsOf(org).extensions.shop) return "catalogo_desligado";
  if (!resolveEntitlements(org, now).aiAllowed) return "plano_inativo";
  const lead = conversation.leadId ? await ctx.db.get(conversation.leadId) : null;
  // O texto diz que a equipe está com o pedido: sem repasse aberto (rejeitado, devolvido à IA) ele seria falso.
  if (!lead?.handoffState || lead.handoffState.status === "completed") return "repasse_encerrado";
  const hold = { conversationId: conversation._id, leadId: lead._id, agentMemberId: args.agentMemberId, turnStartedAt: args.runStartedAt };
  if (await aiOnHold(ctx, hold, now)) return "ia_retida";
  const transport = transportOf(await resolveConversationChannelConfig(ctx, conversation));
  const eligibility = evaluateEligibility({
    org,
    agent: await ctx.db.get(args.agentMemberId),
    conversation,
    lead: { ...lead, handoffState: undefined },
    contact: lead.contactId ? await ctx.db.get(lead.contactId) : null,
    channelProvider: transport,
    lastInboundStandby: await lastInboundIsStandby(ctx, conversation, transport),
    // Os tetos já foram conferidos na abertura deste turno, e o repasse impede outra resposta depois dele.
    aiReplyCountConversation: 0,
    aiReplyCountLastHour: 0,
    now,
  });
  return eligibility.ok ? null : eligibility.reason;
}

/** Só age se o turno terminou sem responder. O pedido não vai junto: `saveForHandoff` já o gravou, e a equipe pode tê-lo concluído. */
export const internalSend = internalMutation({
  args: { ...replyArgs, queueItemId: v.id("aiReplyQueue") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const now = Date.now();
    const item = await ctx.db.get(args.queueItemId);
    const conversation = await ctx.db.get(args.conversationId);
    if (!item || !conversation || item.status === "done") return null;
    // Recusado por outro motivo (pausa, pessoa respondeu): silêncio é o certo.
    if (item.status === "skipped" && item.error !== "handoff_pendente" && item.error !== QUEUE_ZOMBIE_REASON) return null;
    const lock = await getAiTurnLock(ctx, args.conversationId);
    const running = item.status === "processing" && now - item.updatedAt <= QUEUE_PROCESSING_DEAD_MS;
    if (running || (lock && lock.leaseUntil > now)) {
      await ctx.scheduler.runAfter(HANDOFF_REPLY_CHECK_MS, internal.catalogHandoffReply.internalSend, args);
      return null;
    }
    // A action morreu com o item na mão: fecha pela porta dos zumbis, que também encerra a run órfã.
    if (item.status === "processing") await closeDeadQueueItem(ctx, item._id, now);
    const run = await ctx.db.get(args.agentRunId);
    if (run?.status === "running") await ctx.db.patch(run._id, { status: "error", error: QUEUE_ZOMBIE_REASON, finishedAt: now });

    const blocked = await blockedNow(ctx, conversation, args, now);
    if (blocked) {
      await ctx.db.patch(item._id, { status: "skipped", error: "handoff_pendente", updatedAt: now });
      console.warn(JSON.stringify({ event: "catalogHandoffReply", committed: false, reason: blocked }));
      return null;
    }
    const { suggest, runStartedAt, ...reply } = args;
    const transport = transportOf(await resolveConversationChannelConfig(ctx, conversation));
    const text = formatReplyForTransport(reply.text, transport);
    const runId = `handoff-reply:${args.queueItemId}`;
    await upsertRuntime(ctx, { organizationId: conversation.organizationId, conversationId: conversation._id }, { aiTurnLock: { runId, leaseUntil: now + HANDOFF_REPLY_CHECK_MS } });
    await ctx.db.patch(item._id, { status: "processing", updatedAt: now });
    const agent = await ctx.db.get(args.agentMemberId);
    // Mudou para sugestão enquanto isso: vale a escolha mais cuidadosa.
    const draft = suggest || agent?.agentProfile?.mode !== "autopilot";
    const commit: { committed: boolean; reason?: string } = draft
      ? await ctx.runMutation(internal.attendant.internalCommitAiSuggestion, { ...reply, text, runId, proposedActions: [], bubbles: true })
      : await ctx.runMutation(internal.attendant.internalCommitAiReply, { ...reply, text, runId, runStartedAt, allowPendingHandoff: true, bubbles: true });
    if (!commit.committed) {
      await ctx.db.patch(item._id, { status: "skipped", error: commit.reason, updatedAt: now });
      await releaseAiTurnLock(ctx, conversation._id, runId);
    }
    console.warn(JSON.stringify({ event: "catalogHandoffReply", committed: commit.committed }));
    return null;
  },
});
