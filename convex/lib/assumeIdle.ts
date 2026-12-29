/**
 * "A IA retoma quando quem assumiu deixa o cliente sem resposta" (`aiConfig.humanHold.assumeIdleMinutes`).
 *
 * Vale para conversa 1 a 1 com pausa INDEFINIDA de pessoa ("Assumir", "Pausar IA", repasse aceito): nem espera por
 * resposta humana (`lib/humanHold.ts`), nem pausa de agente. A contagem começa na primeira mensagem do cliente sem
 * resposta recebida DEPOIS que a opção foi ligada, ou no "assumir" se ele for posterior. Sem mensagem esperando,
 * nada acontece.
 *
 * Um despertar por conversa (`conversationRuntime.assumeIdle`), armado no inbound e no "assumir", sem cron. Resposta
 * da equipe não mexe no despertar: o job relê tudo (`planAssumeIdle`) e rearma ou encerra. O job
 * (`humanHold.internalAssumeIdleWake`) devolve pela porta de "Devolver à IA" (`attendant.returnToAiCore`).
 *
 * INVARIANTE: opção desligada = nenhuma escrita.
 */
import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { orgAiActive } from "./agentSecurity";
import { isWithinSchedule, nextOpening } from "./agentSchedule";
import { resolveConversationChannelConfig, transportOf } from "./channelResolve";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { isAiPaused, pickAttendantFor } from "./conversationAiMode";
import { getRuntime, upsertRuntime, type ConversationRuntime } from "./conversationRuntime";
import { answersCustomer, cameAfter, HOLD_RESUME_MAX_AGE_MS } from "./humanHold";
import { getLeadRef } from "./leadRef";

/** Valores de "volta depois de assumir" (minutos). Ausente = nunca. */
export const ASSUME_IDLE_MINUTES = [60, 240, 720, 1440] as const;

/** Mensagens recentes olhadas para achar quem espera resposta. */
const WAITING_SCAN = 100;
const OFFICIAL_WINDOW_MS = 24 * 60 * 60_000;

export function isAllowedAssumeIdle(value: number): boolean {
  return (ASSUME_IDLE_MINUTES as readonly number[]).includes(value);
}

/** A opção vigente da conta, ou `null`. Valor fora da lista ou sem `assumeIdleSince` conta como desligado. */
export function assumeIdleOf(org: Pick<Doc<"organizations">, "settings"> | null): { minutes: number; since: number } | null {
  const hold = org?.settings.aiConfig?.humanHold;
  if (org?.settings.aiConfig?.enabled !== true || !hold) return null;
  const { assumeIdleMinutes: minutes, assumeIdleSince: since } = hold;
  return minutes !== undefined && since !== undefined && isAllowedAssumeIdle(minutes) ? { minutes, since } : null;
}

/** Pausa indefinida de PESSOA (o que "Assumir", "Pausar IA" e o repasse aceito gravam). */
export function isPausedByPerson(
  conversation: Pick<Doc<"conversations">, "aiPausedUntil" | "aiPausedByAgentId" | "aiPauseInfo">
): boolean {
  return isAiPaused(conversation.aiPausedUntil) && conversation.aiPausedByAgentId === undefined && conversation.aiPauseInfo === undefined;
}

/**
 * Quem espera resposta: a primeira (onde a contagem começa) e a última mensagem do cliente sem resposta, só as
 * posteriores a `since`. `null` = ninguém esperando.
 */
async function unansweredMessages(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  since: number,
  now: number
): Promise<{ first: Doc<"messages">; last: Doc<"messages"> } | null> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gt("createdAt", since))
    .order("desc")
    .take(WAITING_SCAN);
  const replies: Doc<"messages">[] = [];
  for (const message of recent) {
    if (message.direction !== "outbound" || message.isInternal) continue;
    if (await answersCustomer(ctx, conversation, message, now)) replies.push(message);
  }
  const waiting = recent.filter(
    (m) =>
      m.direction === "inbound" &&
      m.senderType === "contact" &&
      !m.isInternal &&
      m.metadata?.importedFromHistory !== true &&
      !replies.some((reply) => cameAfter(reply, m))
  );
  // `recent` é do mais novo para o mais antigo.
  return waiting.length > 0 ? { first: waiting[waiting.length - 1], last: waiting[0] } : null;
}

/**
 * A conversa vai voltar para a IA, e quando? `null` = não vai. `at` já respeita o expediente; `at <= now` = agora.
 * Usado para armar (o instante que a tela mostra) e no despertar (que relê tudo).
 */
export async function planAssumeIdle(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  takeoverAt: number | undefined,
  now: number
): Promise<{ at: number; lastInbound: Doc<"messages">; minutes: number } | null> {
  if (conversation.kind === "group" || !conversation.leadId) return null;
  if (conversation.archivedAt !== undefined || conversation.status === "closed") return null;
  if (!isPausedByPerson(conversation)) return null;
  if (conversation.botSuspicion && conversation.botSuspicion.clearedAt === undefined) return null;

  const org = await ctx.db.get(conversation.organizationId);
  const option = assumeIdleOf(org);
  if (!option || !orgAiActive(org) || org!.settings.aiConfig?.attendantEnabled === false) return null;

  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead || lead.closedAt !== undefined) return null;
  // Repasse esperando uma pessoa: pediram gente, não devolve. (`returnToAiCore` cancelaria o pendente.)
  if (lead.handoffState && lead.handoffState.status !== "completed") return null;
  const handoffs = await ctx.db
    .query("handoffs")
    .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
    .collect();
  if (handoffs.some((h) => h.status === "pending")) return null;
  // Lead com um agente de integração não é "uma pessoa assumiu": a porta não tira dele.
  const owner = lead.assignedTo ? await ctx.db.get(lead.assignedTo) : null;
  if (owner && owner.type === "ai" && owner.agentProfile?.kind !== "attendant") return null;

  const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
  if (contact?.aiOptOut === true || isOffBusiness(effectiveRelation(contact, conversation))) return null;

  const aiMembers = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", conversation.organizationId).eq("type", "ai"))
    .collect();
  const agent = pickAttendantFor(aiMembers, conversation, lead);
  if (!agent || agent.agentProfile?.kind !== "attendant" || agent.agentProfile.mode === "classify") return null;

  const waiting = await unansweredMessages(ctx, conversation, option.since, now);
  if (!waiting) return null;

  const wait = option.minutes * 60_000;
  let at = Math.max(Math.max(waiting.first.createdAt, takeoverAt ?? 0) + wait, now);
  const schedule = agent.agentProfile.schedule;
  if (!isWithinSchedule(schedule, at)) {
    const opening = nextOpening(schedule, at);
    if (opening <= at) return null; // agenda que nunca abre
    at = opening;
  }
  // Regra das 12 h da retomada, contada a partir do vencimento (senão 12 h e 24 h nunca responderiam).
  if (at - waiting.last.createdAt > wait + HOLD_RESUME_MAX_AGE_MS) return null;
  // API oficial do WhatsApp: fora da janela de 24 h a IA não envia, então não promete.
  const channelConfig = await resolveConversationChannelConfig(ctx, conversation);
  if (transportOf(channelConfig) === "meta" && at >= (conversation.lastInboundAt ?? 0) + OFFICIAL_WINDOW_MS) return null;

  return { at, lastInbound: waiting.last, minutes: option.minutes };
}

/** O instante que a tela mostra. Só escreve quando muda (o doc da conversa invalida a lista). */
async function showAutoReturnAt(ctx: MutationCtx, conversation: Doc<"conversations">, at: number | undefined): Promise<void> {
  if (conversation.aiAutoReturnAt !== at) await ctx.db.patch(conversation._id, { aiAutoReturnAt: at });
}

export async function scheduleAssumeIdleWake(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  at: number,
  runtime: ConversationRuntime | null
): Promise<void> {
  await showAutoReturnAt(ctx, conversation, at);
  await upsertRuntime(
    ctx,
    { organizationId: conversation.organizationId, conversationId: conversation._id },
    { assumeIdle: { ...runtime?.assumeIdle, wakeAt: at } },
    runtime
  );
  await ctx.scheduler.runAfter(Math.max(0, at - Date.now()), internal.humanHold.internalAssumeIdleWake, {
    conversationId: conversation._id,
    wakeAt: at,
  });
}

/**
 * Chamada quando o cliente escreve numa conversa pausada (`internalEnqueueFromInbound`) e quando uma PESSOA assume
 * (`takeoverBy`: "Assumir", "Pausar IA", repasse aceito), que recomeça a contagem. Opção desligada sai sem escrever.
 */
export async function armAssumeIdle(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  opts?: { takeoverBy: Id<"teamMembers"> }
): Promise<void> {
  const conversation = await ctx.db.get(conversationId);
  if (!conversation || !isPausedByPerson(conversation)) return;
  if (!assumeIdleOf(await ctx.db.get(conversation.organizationId))) return;

  const now = Date.now();
  let runtime = await getRuntime(ctx, conversationId);
  if (opts) {
    await upsertRuntime(
      ctx,
      { organizationId: conversation.organizationId, conversationId },
      { assumeIdle: { wakeAt: runtime?.assumeIdle?.wakeAt, takeoverAt: now, takeoverBy: opts.takeoverBy } },
      runtime
    );
    runtime = await getRuntime(ctx, conversationId);
  }
  const plan = await planAssumeIdle(ctx, conversation, runtime?.assumeIdle?.takeoverAt, now);
  if (!plan) return await showAutoReturnAt(ctx, conversation, undefined);
  const armed = runtime?.assumeIdle?.wakeAt;
  // Já há um que dispara até lá (ele relê e rearma). Um mais tardio é trocado.
  if (armed !== undefined && armed > now && armed <= plan.at) return await showAutoReturnAt(ctx, conversation, plan.at);
  await scheduleAssumeIdleWake(ctx, conversation, plan.at, runtime);
}
