/**
 * Follow-up que o PRÓPRIO Atendente IA executa (v0.60).
 *
 * O caso real que originou tudo: a cliente disse "já já faço o teu pix", a IA
 * criou a tarefa "Cobrar comprovante", com ela mesma como responsável, para
 * dali a 24 h. A tarefa venceu e **nada aconteceu** — nenhum cron trata
 * `type:"task"`, notificação in-app e e-mail pulam membro `type:"ai"`, e o
 * atendente nunca lê `tasks`. A tarefa era cosmética (P0.2 do gap analysis).
 *
 * A ideia central: no dia, a IA NÃO manda um texto pré-gravado — ela roda um
 * TURNO novo, lendo a conversa como ela está naquele momento. Se o comprovante
 * chegou às 9h, às 16h27 ela não cobra nada. Por isso a feature não reusa
 * `scheduledMessages` (texto congelado, zero re-checagem) e sim a fila do
 * atendente inteira: `aiReplyQueue` → claim → commit, com uma ORIGEM nova
 * (`origin: "follow_up"`).
 *
 * Este arquivo é o disparo e a superfície: `fire` (a cadeia de guardas),
 * o watchdog, a adoção de uma tarefa existente e a API que a tela usa.
 * O ciclo de vida compartilhado mora em `lib/followUpOps.ts`.
 */
import { isOptedOutAnySpelling } from "./lib/whatsappCheck";
import { resolveTaskNotifications } from "./lib/notificationResolve";
import { v } from "convex/values";
import { cronsDisabled } from "./lib/cronGuard";
import { internalMutation, mutation, query, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import {
  assertConversationAccess,
  assertConversationIdAccess,
  assertTaskAccess,
  canAccessConversation,
  canAccessTask,
} from "./lib/memberScopeDb";
import { isSessionLostState } from "./lib/channelHealthSignals";
import { orgAiActive } from "./lib/agentSecurity";
import { resolveConversationChannelConfig, transportOf } from "./lib/channelResolve";
import { channelDisplayName } from "./lib/channelTransport";
import { evaluateEligibility, findAttendantForConversation, lastInboundIsStandby } from "./attendant";
import { getLeadRef } from "./lib/leadRef";
import { releaseAiTurnLock } from "./lib/conversationRuntime";
import { isHumanReplyHeld, isPauseOwnedByReply } from "./lib/conversationAiMode";
import { isHumanHoldOn } from "./lib/humanHold";
import { findLiveQueueItem } from "./lib/aiQueueZombies";
import { normalizeCampaignPhone } from "./lib/phone";
import { resolveDefaultCountry } from "./lib/orgPhone";
import {
  followUpWindow,
  isWithinSchedule,
  nextOpening,
  formatLocalShort,
} from "./lib/agentSchedule";
import { resolveAgentTimezone } from "./lib/promptDateTime";
import { parseEventEnd, resolveFollowUpSettings } from "./lib/followUpSettings";
import { sanitizeFollowUpNote } from "./lib/followUpNote";
import {
  FOLLOW_UP_TEAM_REQUEST_REASON,
  MAX_DEFERRALS,
  QUEUE_BUSY_DELAY_MS,
  armFollowUp,
  cancelArmedFollowUp,
  computeChainIndex,
  dailyFollowUpCapReached,
  describeFollowUpReason,
  endFollowUpOfLostLead,
  followUpForTask,
  isPromiseAfterLoss,
  isTerminalFollowUp,
  lostSince,
  nextUtcDayStart,
  pendingFollowUpsForConversation,
  resolveFollowUpOutcome,
} from "./lib/followUpOps";

/** Backoff da sessão bridge instável (mesmo molde do `groupPostWorker`). */
const BRIDGE_BACKOFF_MS = [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
/** Watchdog: prazo estourado há mais que isto = agendamento perdido. */
const WATCHDOG_LATE_MS = 15 * 60 * 1000;
/** Watchdog: item parado em `queued` além disto = turno morreu no caminho. */
const WATCHDOG_STUCK_MS = 30 * 60 * 1000;
/**
 * Prazo MUITO maior para quem já tem `resultMessageId`: a mensagem foi
 * comprometida e só falta o provider confirmar. O dispatch pode demorar de
 * verdade (cursor do canal, congelamento de 30 min por qualidade, retry com
 * backoff) — escalar em 30 min chamaria um humano para um envio que está
 * simplesmente na fila.
 */
const WATCHDOG_COMMITTED_MS = 6 * 60 * 60 * 1000;
/** Tolerância do guard de disparo antecipado (jitter de relógio/agendador). */
const EARLY_FIRE_TOLERANCE_MS = 60 * 1000;

type FireResult = { ok: boolean; reason: string | null };

const fireResultValidator = v.object({
  ok: v.boolean(),
  reason: v.union(v.string(), v.null()),
});

/**
 * A CADEIA DE GUARDAS do follow-up, na ordem do plano (4.3). Toda saída daqui
 * ou re-arma o disparo ou encerra o follow-up com um desfecho — nunca o deixa
 * pendurado.
 *
 * `manual: true` = "Executar agora", clicado por uma pessoa: pula a janela de
 * silêncio (é decisão do operador) e mantém TODAS as outras guardas. Não é um
 * atalho para o envio.
 */
async function fireCore(
  ctx: MutationCtx,
  followUpId: Id<"aiFollowUps">,
  opts?: { manual?: boolean }
): Promise<FireResult> {
  const followUp = await ctx.db.get(followUpId);
  if (!followUp) return { ok: false, reason: "follow_up_inexistente" };

  // PASSO 1 — guard de idempotência. Não basta comparar o prazo esperado (dois
  // armamentos com o MESMO prazo mandariam duas mensagens): a transição
  // `scheduled → queued` acontece na mesma transação do insert na fila, e o OCC
  // do Convex faz o segundo `fire` reexecutar e ver `queued`.
  if (followUp.status !== "scheduled") return { ok: false, reason: "nao_agendado" };

  const now = Date.now();

  // PASSO 2 — relê a TAREFA (rede de segurança de 4.1): mesmo que um escritor
  // de `tasks` esqueça de chamar `syncFollowUpForTask`, nada sai indevido.
  const task = await ctx.db.get(followUp.taskId);
  if (!task) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "tarefa_excluida" });
    return { ok: false, reason: "tarefa_excluida" };
  }
  if (task.status !== "pending" && task.status !== "in_progress") {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: task.status === "completed" ? "tarefa_concluida" : "tarefa_cancelada",
    });
    return { ok: false, reason: "tarefa_nao_pendente" };
  }
  if (task.assignedTo !== followUp.agentMemberId) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "tarefa_de_outro" });
    return { ok: false, reason: "tarefa_de_outro" };
  }
  if (task.dueDate === undefined) {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: "tarefa_sem_prazo",
    });
    return { ok: false, reason: "tarefa_sem_prazo" };
  }
  // Adiada por um humano ("lembrar depois"): o `snoozeTask` não mexe em
  // `dueDate` (ele só reagenda lembrete de `type:"reminder"`), então sem esta
  // guarda a IA mandaria a mensagem no prazo antigo, contra a decisão de quem
  // adiou. Re-arma para o fim do soneca.
  if (task.snoozedUntil !== undefined && task.snoozedUntil > now && !opts?.manual) {
    await armFollowUp(ctx, followUp, task.snoozedUntil, now);
    return { ok: false, reason: "adiada_pela_equipe" };
  }
  if (task.dueDate !== followUp.dueAt && !opts?.manual) {
    // Remarcada enquanto o job dormia: re-arma no prazo NOVO.
    await ctx.db.patch(followUp._id, { dueAt: task.dueDate, updatedAt: now });
    await armFollowUp(ctx, (await ctx.db.get(followUp._id))!, task.dueDate, now);
    return { ok: false, reason: "remarcado" };
  }

  // JOB ZUMBI: acordou ANTES do instante para o qual o follow-up está armado
  // hoje. Acontece quando alguém usou "Executar agora" (que consome o
  // follow-up fora da hora) e o turno depois abortou e remarcou — o `runAt` do
  // prazo original continuava vivo e mandaria a mensagem dias antes. A
  // comparação é com `nextFireAt`, não com `dueAt`: os re-armes por adiamento
  // (fila ocupada, janela, teto diário, soneca) NÃO movem o prazo da tarefa.
  if (
    !opts?.manual &&
    followUp.nextFireAt !== undefined &&
    now < followUp.nextFireAt - EARLY_FIRE_TOLERANCE_MS
  ) {
    // Sem job vivo (o campo foi zerado por um caminho antigo), re-arma; com
    // job vivo, some em silêncio — quem vai disparar é ele.
    if (!followUp.schedulerFnId) {
      await armFollowUp(ctx, followUp, followUp.nextFireAt, now, { withJitter: false });
    }
    return { ok: false, reason: "disparo_antecipado" };
  }

  const conversation = await ctx.db.get(followUp.conversationId);
  if (!conversation || conversation.organizationId !== followUp.organizationId) {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: "conversa_removida",
    });
    return { ok: false, reason: "conversa_removida" };
  }
  // PASSO 5 — guardas que a elegibilidade NÃO tem. Conversa arquivada: alguém
  // fechou aquele atendimento; reabri-lo com uma cobrança seria ruído.
  if (conversation.archivedAt !== undefined) {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: "conversa_arquivada",
    });
    return { ok: false, reason: "conversa_arquivada" };
  }

  const org = await ctx.db.get(followUp.organizationId);
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  // Lead ARQUIVADO: a equipe tirou este negócio do funil. Arquivar lead NÃO
  // arquiva a conversa (`bulkArchiveLeads` só mexe no lead), então a guarda de
  // conversa arquivada, sozinha, deixava a IA cobrar um cliente de um lead que
  // ninguém mais acompanha.
  if (lead?.archivedAt !== undefined) {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: "lead_arquivado",
    });
    return { ok: false, reason: "lead_arquivado" };
  }
  // Lead PERDIDO: não se cobra quem a equipe já deu como perdido. Lead ganho
  // segue recebendo (pós-venda). Promessa feita no turno da perda, ou depois
  // dela, volta para a equipe; a anterior é cancelada.
  const lostAt = await lostSince(ctx, lead);
  if (lostAt !== null) {
    await endFollowUpOfLostLead(ctx, followUp, { openPromise: isPromiseAfterLoss(followUp, lostAt) });
    return { ok: false, reason: "lead_perdido" };
  }
  // Evento alvo já passou (v0.64): com `followUps.eventDateField` configurado e
  // o lead com data legível, cobrar o cliente de um evento que já aconteceu é
  // ruído. Data ausente/ilegível = sem guarda. Só-data vale até o fim do dia.
  const followUpAgent = await ctx.db.get(followUp.agentMemberId);
  const eventField = resolveFollowUpSettings(followUpAgent?.agentProfile, null).eventDateField;
  if (eventField && lead) {
    const eventEnd = parseEventEnd(lead.customFields?.[eventField]);
    if (eventEnd !== null && eventEnd < now) {
      await resolveFollowUpOutcome(ctx, followUp._id, {
        kind: "canceled",
        reason: "evento_passado",
      });
      // A tarefa existia só para a IA cobrar esse evento: sem o evento ela viraria
      // uma tarefa-zumbi atribuída ao atendente, então é cancelada junto.
      await ctx.db.patch(task._id, { status: "cancelled", updatedAt: now });
      await resolveTaskNotifications(ctx, task, "task_cancelled");
      return { ok: false, reason: "evento_passado" };
    }
  }
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  const channelConfig = await resolveConversationChannelConfig(ctx, conversation);
  const provider = transportOf(channelConfig);

  // PASSO 4 — `findAttendantForConversation` ANTES da elegibilidade: só a
  // segunda deixaria passar canal fora do escopo do perfil ou lead em board
  // que o atendente não cobre.
  const agent = await findAttendantForConversation(ctx, org, conversation, lead, channelConfig);
  if (!agent || agent._id !== followUp.agentMemberId) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason: "sem_atendente" });
    return { ok: false, reason: "sem_atendente" };
  }

  const profile = agent.agentProfile!;
  const settings = resolveFollowUpSettings(profile, provider);
  const timezone = resolveAgentTimezone(profile.schedule?.timezone, org?.settings.timezone);

  // PASSO 3 — modo desligado: a tarefa vira de gente em vez de vencer calada.
  if (settings.mode === "off") {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason: "modo_desligado" });
    return { ok: false, reason: "modo_desligado" };
  }

  // PASSO 5 — opt-out. Follow-up é mensagem ATIVA: quem escreveu "SAIR" pediu
  // exatamente para não receber isto. O atendente só olhava `contact.aiOptOut`,
  // que é outra coisa (e não cobre quem digitou a palavra no meio de uma
  // campanha).
  // Instagram/Messenger (F3): por IDENTIDADE, não por telefone — o contato de
  // um PSID/IGSID não tem telefone, e "sem telefone" NÃO pode virar "sem
  // opt-out" em silêncio. Vale o `optedOutAt` da identidade do contato PARA O
  // CONFIG DA CONVERSA; sem identidade resolvível, falha fechado (a resposta
  // também não teria destino).
  if (provider === "instagram" || provider === "messenger") {
    const identities = contact
      ? await ctx.db
          .query("contactChannelIdentities")
          .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
          .take(50)
      : [];
    const identity = identities.find(
      (i) => i.channelConfigId === channelConfig?._id && i.organizationId === followUp.organizationId
    );
    if (!identity) {
      await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason: "sem_identidade" });
      return { ok: false, reason: "sem_identidade" };
    }
    if (identity.optedOutAt !== undefined) {
      await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "opt_out" });
      return { ok: false, reason: "opt_out" };
    }
  }
  const phone =
    provider !== "instagram" && provider !== "messenger" && contact?.phone
      ? normalizeCampaignPhone(contact.phone, resolveDefaultCountry(org?.settings))
      : null;
  if (phone?.ok) {
    // Ambas as grafias BR (o opt-out por palavra-chave grava o JID cru).
    const optOut = await isOptedOutAnySpelling(ctx, followUp.organizationId, phone.phone);
    if (optOut) {
      await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "opt_out" });
      return { ok: false, reason: "opt_out" };
    }
  }

  // PASSO 5 — sessão bridge caída: ADIA com backoff antes de desistir (o
  // número costuma voltar sozinho).
  if (
    provider === "bridge" &&
    (isSessionLostState(channelConfig?.bridgeSessionState) ||
      channelConfig?.bridgeSessionState === "disconnected")
  ) {
    return await deferOrEscalate(ctx, followUp, now, {
      delayMs: BRIDGE_BACKOFF_MS[Math.min(followUp.deferrals, BRIDGE_BACKOFF_MS.length - 1)],
      reason: "bridge_offline",
    });
  }

  // PASSO 6 — JANELA DE FOLLOW-UP = horário de atendimento ∩ silêncio (default
  // 8–20 h). Vale SEMPRE, não só quando falta horário configurado: o atendente
  // real do Eric é 24 h, e sem a interseção um "te chamo amanhã" viraria uma
  // cobrança de Pix às 3h da manhã.
  const window = followUpWindow(
    profile.schedule,
    timezone,
    settings.quietStartHour,
    settings.quietEndHour
  );
  if (!opts?.manual && !isWithinSchedule(window, now)) {
    const at = nextOpening(window, now);
    await armFollowUp(ctx, followUp, at, now);
    return { ok: false, reason: "fora_da_janela" };
  }

  // PASSO 7 — o turno REATIVO vence: o cliente acabou de escrever e há item na
  // fila. Adia; normalmente o próprio turno normal resolve o follow-up (ele o
  // vê no prompt).
  // Item morto (zumbi) não ocupa a fila: é fechado e o follow-up segue.
  for (const status of ["pending", "processing"] as const) {
    const inFlight = await findLiveQueueItem(ctx, conversation._id, status, now);
    if (inFlight) {
      return await deferOrEscalate(ctx, followUp, now, {
        delayMs: QUEUE_BUSY_DELAY_MS,
        reason: "fila_ocupada",
      });
    }
  }

  // PASSO 8 — ANTI-INSISTÊNCIA. Recalculado agora (e não no agendamento):
  // se o cliente falou no meio do caminho, a cadeia zera.
  const chainIndex = await computeChainIndex(
    ctx,
    conversation._id,
    conversation.lastInboundAt
  );
  if (chainIndex !== followUp.chainIndex) {
    await ctx.db.patch(followUp._id, { chainIndex, updatedAt: now });
  }
  if (chainIndex >= settings.maxChain) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason: "cadeia_maxima" });
    return { ok: false, reason: "cadeia_maxima" };
  }

  // PASSO 9 — teto diário POR NÚMERO, COM enforcement (diferente do
  // `dailyCount`, que é só métrica). Re-arma para a próxima abertura de amanhã.
  const pacing = conversation.channelConfigId
    ? await ctx.db
        .query("channelPacing")
        .withIndex("by_channel_config", (q) =>
          q.eq("channelConfigId", conversation.channelConfigId!)
        )
        .first()
    : null;
  if (dailyFollowUpCapReached(pacing?.followUpDaily, now, settings.dailyCap)) {
    const at = nextOpening(window, nextUtcDayStart(now));
    await armFollowUp(ctx, followUp, at, now);
    return { ok: false, reason: "teto_diario" };
  }

  // PASSO 10 — elegibilidade do atendente. Duas exceções DELIBERADAS, ambas
  // testadas: `janela_24h` no Meta segue para o caminho RASCUNHO (o texto fica
  // pronto para quando a janela reabrir — 4.7) e `fora_do_horario` já foi
  // decidido pela janela de follow-up, acima.
  const counts = await countAiRepliesForFollowUp(ctx, conversation._id, now);
  const lastInboundStandby = await lastInboundIsStandby(ctx, conversation, provider);
  const eligibility = evaluateEligibility({
    org,
    agent,
    conversation,
    lead,
    contact,
    channelProvider: provider,
    lastInboundStandby,
    aiReplyCountConversation: counts.total,
    aiReplyCountLastHour: counts.lastHour,
    now,
  });
  if (!eligibility.ok) {
    let reason = eligibility.reason;
    let tolerated = reason === "janela_24h" || reason === "fora_do_horario";
    if (tolerated) {
      // A elegibilidade CURTO-CIRCUITA no primeiro motivo, e horário (nº 8) vem
      // antes de tetos (9), aceite do bridge (10) e janela (11). Sem re-avaliar
      // a cadeia inteira com os dois motivos tolerados neutralizados, um teto
      // estourado ou um bridge sem aceite passariam escondidos atrás do
      // "fora_do_horario" — e a run só morreria no commit, já paga.
      const recheck = evaluateEligibility({
        org,
        agent: { ...agent, agentProfile: { ...profile, schedule: undefined } },
        conversation: { ...conversation, lastInboundAt: now },
        lead,
        contact,
        channelProvider: provider,
        lastInboundStandby,
        aiReplyCountConversation: counts.total,
        aiReplyCountLastHour: counts.lastHour,
        now,
      });
      if (!recheck.ok) {
        tolerated = false;
        reason = recheck.reason;
      }
    }
    if (!tolerated) {
      // A equipe respondeu e a espera tem prazo (`lib/humanHold.ts`): o follow-up aguarda o vencimento em vez de
      // virar tarefa de gente. "Até devolver" e pausa de agente por baixo seguem como antes. No "Executar agora"
      // nada é remarcado. Sem teto de adiamentos: só há novo adiamento se a equipe responder de novo.
      if (
        reason === "ia_pausada" &&
        isHumanHoldOn(org) &&
        isHumanReplyHeld(conversation, now) &&
        isPauseOwnedByReply(conversation) &&
        conversation.aiPausedUntil! < Number.MAX_SAFE_INTEGER
      ) {
        if (!opts?.manual) await armFollowUp(ctx, followUp, nextOpening(window, conversation.aiPausedUntil!), now);
        return { ok: false, reason: opts?.manual ? reason : `adiado_${reason}` };
      }
      if (reason === "opt_out") {
        await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "opt_out" });
      } else {
        await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason });
      }
      return { ok: false, reason };
    }
  }

  // PASSO 11 — enfileira o turno. `triggerMessageId` é a última mensagem da
  // conversa: o turno lê o histórico inteiro, este campo é só o ponteiro.
  const lastMessage = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id))
    .order("desc")
    .first();
  if (!lastMessage) {
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "needs_human",
      reason: "conversa_sem_mensagens",
    });
    return { ok: false, reason: "conversa_sem_mensagens" };
  }

  const queueItemId = await ctx.db.insert("aiReplyQueue", {
    organizationId: followUp.organizationId,
    conversationId: conversation._id,
    triggerMessageId: lastMessage._id,
    agentMemberId: agent._id,
    status: "pending",
    attempts: 0,
    nextAttemptAt: now, // follow-up não tem rajada para agrupar
    origin: "follow_up",
    followUpId: followUp._id,
    createdAt: now,
    updatedAt: now,
  });
  // Cancela o `runAt` ainda pendente ANTES de esquecer o handle: é o caso do
  // "Executar agora", que consome o follow-up muito antes do prazo original —
  // sem isto sobrava um job órfão capaz de disparar sozinho lá na frente.
  await cancelArmedFollowUp(ctx, followUp);
  await ctx.db.patch(followUp._id, {
    status: "queued",
    firedAt: now,
    queueItemId,
    deferrals: 0,
    schedulerFnId: undefined,
    nextFireAt: undefined,
    updatedAt: now,
  });
  await ctx.scheduler.runAfter(0, internal.attendant.internalProcessQueueItem, { queueItemId });
  return { ok: true, reason: null };
}

/** Adia com teto: estourado, a tarefa vira de gente (nunca silêncio). */
async function deferOrEscalate(
  ctx: MutationCtx,
  followUp: Doc<"aiFollowUps">,
  now: number,
  opts: { delayMs: number; reason: string }
): Promise<FireResult> {
  if (followUp.deferrals >= MAX_DEFERRALS) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "needs_human", reason: opts.reason });
    return { ok: false, reason: opts.reason };
  }
  await ctx.db.patch(followUp._id, { deferrals: followUp.deferrals + 1, updatedAt: now });
  await armFollowUp(ctx, (await ctx.db.get(followUp._id))!, now + opts.delayMs, now, {
    withJitter: false,
  });
  return { ok: false, reason: `adiado_${opts.reason}` };
}

/** Mesma contagem do atendente (outbound da IA, sem notas internas nem balões seguintes da mesma resposta). */
async function countAiRepliesForFollowUp(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  now: number
): Promise<{ total: number; lastHour: number }> {
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId))
    .order("desc")
    .take(200);
  const aiOutbound = recent.filter(
    (m) => m.direction === "outbound" && m.senderType === "ai" && !m.isInternal && !m.metadata?.replyPart
  );
  return {
    total: aiOutbound.length,
    lastHour: aiOutbound.filter((m) => m.createdAt > now - 60 * 60 * 1000).length,
  };
}

export const fire = internalMutation({
  args: { followUpId: v.id("aiFollowUps") },
  returns: fireResultValidator,
  handler: async (ctx, args) => await fireCore(ctx, args.followUpId),
});

/**
 * Turno de follow-up que terminou SEM mensagem. Chamado pela action quando o
 * modelo não produziu `replyToCustomer` — que num follow-up pode ser SUCESSO
 * ("já resolveu, não vou cobrar") e não pode virar 4 retries + repasse.
 */
export const internalFinishSilentTurn = internalMutation({
  args: {
    queueItemId: v.id("aiReplyQueue"),
    conversationId: v.id("conversations"),
    runId: v.string(),
    followUpId: v.id("aiFollowUps"),
    resolved: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const item = await ctx.db.get(args.queueItemId);
    if (item && item.status === "processing") {
      await ctx.db.patch(item._id, {
        status: args.resolved ? "done" : "skipped",
        error: args.resolved ? undefined : "modelo_sem_resposta",
        updatedAt: now,
      });
    }
    await releaseAiTurnLock(ctx, args.conversationId, args.runId);
    // `resolved` = a IA chamou `resolveFollowUp` (o desfecho já foi gravado por
    // aquela tool). Sem isso, ela não decidiu nada — e "nada" não pode ser o
    // fim da linha de uma tarefa que alguém está esperando.
    if (!args.resolved) {
      await resolveFollowUpOutcome(ctx, args.followUpId, {
        kind: "needs_human",
        reason: "modelo_sem_resposta",
      });
    }
    return null;
  },
});

/**
 * A IA pediu alguém da equipe DURANTE um turno de follow-up (`requestHandoff`,
 * ou o texto seguro da agenda depois de duas afirmações barradas). Num
 * follow-up isso NUNCA abre repasse: um repasse pendente aciona a condição 5
 * (`handoff_pendente`) e deixa a IA muda para o próximo inbound do cliente (caso
 * real: ~35 h sem IA, 15 mensagens do cliente puladas). Vira `needs_human`
 * (`ia_pediu_equipe`) pela porta única: tarefa de volta para a equipe,
 * comentário, sino e webhook, sem `handoffState` — a IA continua elegível.
 *
 * `detail` chega JÁ saneado (`sanitizeFollowUpNote`, no executor); a porta não
 * saneia. `runStartedAt` deixa este pedido vencer um `not_needed` gravado pela
 * mesma run. Devolve `false` quando o follow-up não existe ou é de outra
 * conversa, ou quando ele já estava encerrado sem ser `needs_human` (nada foi avisado).
 */
export const internalFollowUpAskTeam = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    conversationId: v.id("conversations"),
    followUpId: v.id("aiFollowUps"),
    detail: v.optional(v.string()),
    runStartedAt: v.number(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const followUp = await ctx.db.get(args.followUpId);
    if (
      !followUp ||
      followUp.organizationId !== args.organizationId ||
      followUp.conversationId !== args.conversationId
    ) {
      return false;
    }
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "needs_human",
      reason: FOLLOW_UP_TEAM_REQUEST_REASON,
      ...(args.detail ? { detail: args.detail } : {}),
      sameRunSince: args.runStartedAt,
    });
    // A porta é no-op sobre follow-up já terminal (tarefa cancelada no meio da run, opt-out…): aí NINGUÉM foi avisado, e o modelo
    // não pode ouvir `equipe_avisada` (nem o guard de afirmação ganhar lastro para "já passei para a equipe"). Qualquer
    // `needs_human` conta: este pedido ou uma escalada anterior (ex.: `humano_assumiu`), em que alguém já está com a tarefa.
    const after = await ctx.db.get(followUp._id);
    return after?.status === "needs_human";
  },
});

/**
 * Rede de segurança horária (molde do `groupPostWorker.internalWatchdog`):
 *  - `scheduled` com prazo vencido há mais de 15 min = `runAt` perdido (deploy,
 *    restore, job cancelado) → re-dispara;
 *  - `queued` parado há mais de 30 min = o turno morreu no caminho → vira
 *    `needs_human`, que é o ponto da feature: nada fica pendurado.
 */
export const internalWatchdog = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (cronsDisabled()) return null;
    const now = Date.now();

    const late = await ctx.db
      .query("aiFollowUps")
      .withIndex("by_status_and_due", (q) =>
        q.eq("status", "scheduled").lt("dueAt", now - WATCHDOG_LATE_MS)
      )
      .take(50);
    for (const followUp of late) {
      await fireCore(ctx, followUp._id);
    }

    const stuck = await ctx.db
      .query("aiFollowUps")
      .withIndex("by_status_and_due", (q) => q.eq("status", "queued"))
      .take(50);
    for (const followUp of stuck) {
      // Com `resultMessageId` a mensagem JÁ foi comprometida e só falta a
      // confirmação do provider — o dispatch tem pacing por número, retry com
      // backoff e congelamento de 30 min por qualidade. Escalar em 30 min
      // chamaria um humano para um envio que está apenas na fila; e se a
      // entrega chegar depois, o gancho conclui a tarefa mesmo assim (o
      // `force` de `applyFollowUpDeliveryUpdate`).
      const committed = followUp.resultMessageId !== undefined;
      const limit = committed ? WATCHDOG_COMMITTED_MS : WATCHDOG_STUCK_MS;
      if (now - followUp.updatedAt < limit) continue;
      await resolveFollowUpOutcome(ctx, followUp._id, {
        kind: "needs_human",
        reason: committed ? "envio_sem_confirmacao" : "modelo_sem_resposta",
      });
    }
    return null;
  },
});

// ── Adoção de uma tarefa existente (seção 9 da aprovação) ──

async function adoptTaskCore(
  ctx: MutationCtx,
  // `member`: só a porta pública (app) passa; a Carteira por responsável vale para quem age pela tela.
  args: { taskId: Id<"tasks">; dueAt?: number; note?: string; member?: Doc<"teamMembers"> }
): Promise<{ ok: true; followUpId: Id<"aiFollowUps"> } | { ok: false; reason: string }> {
  const task = await ctx.db.get(args.taskId);
  if (!task) return { ok: false, reason: "Tarefa não encontrada" };
  if (task.status !== "pending" && task.status !== "in_progress") {
    return { ok: false, reason: "A tarefa já está concluída ou cancelada" };
  }
  const existing = await followUpForTask(ctx, task._id);
  if (existing && !isTerminalFollowUp(existing.status)) {
    return { ok: false, reason: "Esta tarefa já é executada pela IA" };
  }
  if (task.recurrence) {
    return { ok: false, reason: "Tarefa recorrente ainda não pode ser executada pela IA" };
  }
  if (!task.leadId) {
    return { ok: false, reason: "A tarefa precisa estar ligada a um lead" };
  }
  const lead = await ctx.db.get(task.leadId);
  if (!lead || lead.organizationId !== task.organizationId) {
    return { ok: false, reason: "Lead da tarefa não encontrado" };
  }
  if ((await lostSince(ctx, lead)) !== null) {
    return { ok: false, reason: "O lead está fechado como perdido: a IA não envia retorno. Reabra o lead ou faça o contato pela equipe" };
  }
  if (!task.assignedTo) return { ok: false, reason: "A tarefa não tem responsável" };
  const agent = await ctx.db.get(task.assignedTo);
  if (
    !agent ||
    agent.type !== "ai" ||
    agent.status !== "active" ||
    agent.agentProfile?.kind !== "attendant" ||
    agent.organizationId !== task.organizationId
  ) {
    return { ok: false, reason: "A tarefa precisa estar atribuída a um atendente IA ativo" };
  }
  // "Só classificar": o atendente não executa follow-up (o `fire` escalaria na hora).
  if (agent.agentProfile.mode === "classify") {
    return { ok: false, reason: 'O atendente está em "Só classificar" e não executa follow-ups' };
  }

  // Conversa mais recente NÃO arquivada do lead — a mesma regra de
  // `createHandoffCore`: mandar o follow-up para um arquivo antigo não serve.
  const conversations = await ctx.db
    .query("conversations")
    .withIndex("by_lead", (q) => q.eq("leadId", task.leadId!))
    .collect();
  const candidate = [...conversations]
    .filter((c) => c.archivedAt === undefined && c.kind !== "group")
    .sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt))[0];
  if (!candidate) return { ok: false, reason: "O lead não tem conversa ativa" };
  if (args.member) await assertConversationAccess(ctx, args.member, candidate, lead);

  const now = Date.now();
  const dueAt = args.dueAt ?? task.dueDate;
  if (dueAt === undefined) return { ok: false, reason: "A tarefa precisa ter um prazo" };
  if (dueAt <= now) {
    return { ok: false, reason: "O prazo da tarefa precisa estar no futuro (remarque antes)" };
  }

  const org = await ctx.db.get(task.organizationId);
  const channelConfig = await resolveConversationChannelConfig(ctx, candidate);
  const settings = resolveFollowUpSettings(agent.agentProfile, transportOf(channelConfig));
  const timezone = resolveAgentTimezone(
    agent.agentProfile?.schedule?.timezone,
    org?.settings.timezone
  );
  const window = followUpWindow(
    agent.agentProfile?.schedule,
    timezone,
    settings.quietStartHour,
    settings.quietEndHour
  );
  const effectiveDueAt = nextOpening(window, dueAt);

  const note = sanitizeFollowUpNote(args.note ?? task.description);
  const chainIndex = await computeChainIndex(ctx, candidate._id, candidate.lastInboundAt);

  const followUpId = await ctx.db.insert("aiFollowUps", {
    organizationId: task.organizationId,
    taskId: task._id,
    conversationId: candidate._id,
    leadId: lead._id,
    contactId: lead.contactId,
    agentMemberId: agent._id,
    status: "scheduled",
    dueAt: effectiveDueAt,
    ...(note ? { note } : {}),
    chainIndex,
    deferrals: 0,
    createdAt: now,
    updatedAt: now,
  });
  if (task.dueDate !== effectiveDueAt) {
    await ctx.db.patch(task._id, {
      dueDate: effectiveDueAt,
      preDueReminderSentAt: undefined,
      updatedAt: now,
    });
  }
  await armFollowUp(ctx, (await ctx.db.get(followUpId))!, effectiveDueAt, now);

  await ctx.db.insert("auditLogs", {
    organizationId: task.organizationId,
    entityType: "task",
    entityId: task._id,
    action: "update",
    actorId: agent._id,
    actorType: "ai",
    metadata: {
      title: task.title,
      followUpId,
      dueAt: effectiveDueAt,
      via: "adopt_task",
    },
    description: `Tarefa '${task.title}' passou a ser executada pelo atendente IA em ${formatLocalShort(effectiveDueAt, timezone)}`,
    severity: "medium",
    createdAt: now,
  });

  return { ok: true, followUpId };
}

/**
 * Op interna: adota uma tarefa que JÁ existe (a da Marina, por exemplo) como
 * follow-up da IA. Não há backfill automático (D6) — dispararia tudo de uma
 * vez —, então a adoção é sempre um ato deliberado.
 */
export const internalAdoptTask = internalMutation({
  args: {
    taskId: v.id("tasks"),
    dueAt: v.optional(v.number()),
    note: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), followUpId: v.id("aiFollowUps") }),
    v.object({ ok: v.literal(false), reason: v.string() })
  ),
  handler: async (ctx, args) => await adoptTaskCore(ctx, args),
});

// ── API pública (a tela consome só isto) ──

const followUpSummaryValidator = v.object({
  _id: v.id("aiFollowUps"),
  status: v.string(),
  dueAt: v.number(),
  note: v.union(v.string(), v.null()),
  /** Frase pronta (PT-BR) do desfecho. */
  reason: v.union(v.string(), v.null()),
  /** Código estável do motivo (`FOLLOW_UP_REASON_CODES`) para a UI mapear. */
  reasonCode: v.union(v.string(), v.null()),
  chainIndex: v.number(),
  resultMessageId: v.union(v.id("messages"), v.null()),
  draftMessageId: v.union(v.id("messages"), v.null()),
  conversationId: v.id("conversations"),
  agentName: v.union(v.string(), v.null()),
  /** Modo EFETIVO do atendente desta conversa ("off" | "draft" | "send"). */
  effectiveMode: v.string(),
  /**
   * Canal da conversa ("WhatsApp" | "Instagram" | "Messenger") para as cópias
   * da tela (F3). Ausente quando a conversa do follow-up não existe mais.
   */
  channelLabel: v.optional(v.string()),
});

async function summarizeFollowUp(
  ctx: { db: MutationCtx["db"] },
  followUp: Doc<"aiFollowUps">
) {
  const agent = await ctx.db.get(followUp.agentMemberId);
  const conversation = await ctx.db.get(followUp.conversationId);
  const channelConfig = conversation
    ? await resolveConversationChannelConfig(
        ctx as unknown as Parameters<typeof resolveConversationChannelConfig>[0],
        conversation
      )
    : null;
  const settings = resolveFollowUpSettings(agent?.agentProfile, transportOf(channelConfig));
  return {
    _id: followUp._id,
    status: followUp.status,
    dueAt: followUp.dueAt,
    note: followUp.note ?? null,
    reason: followUp.reason ?? null,
    reasonCode: followUp.reasonCode ?? null,
    chainIndex: followUp.chainIndex,
    resultMessageId: followUp.resultMessageId ?? null,
    draftMessageId: followUp.draftMessageId ?? null,
    conversationId: followUp.conversationId,
    agentName: agent?.name ?? null,
    effectiveMode: settings.mode,
    ...(conversation ? { channelLabel: channelDisplayName(transportOf(channelConfig), conversation.channel) } : {}),
  };
}

/** Selo "IA executa em …" no detalhe da tarefa. */
export const getForTask = query({
  args: { taskId: v.id("tasks") },
  returns: v.union(v.null(), followUpSummaryValidator),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return null;
    const member = await requirePermission(ctx, task.organizationId, "tasks", "view_own");
    // Carteira: tarefa invisível = mesma resposta de "sem follow-up".
    if (!(await canAccessTask(ctx, member, task))) return null;
    const followUp = await followUpForTask(ctx, args.taskId);
    if (!followUp) return null;
    // Multi-tenant estrito: o follow-up tem de ser da MESMA org da tarefa.
    if (followUp.organizationId !== task.organizationId) return null;
    // Carteira: o resumo carrega conversationId/motivo/canal da conversa do follow-up.
    const followUpConversation = await ctx.db.get(followUp.conversationId);
    if (followUpConversation && !(await canAccessConversation(ctx, member, followUpConversation))) return null;
    return await summarizeFollowUp(ctx as never, followUp);
  },
});

/** Chip "Follow-up da IA: amanhã 09:00" no header da conversa. */
export const listForConversation = query({
  args: { conversationId: v.id("conversations") },
  returns: v.array(
    v.object({
      _id: v.id("aiFollowUps"),
      taskId: v.id("tasks"),
      title: v.string(),
      dueAt: v.number(),
      status: v.string(),
      note: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) return [];
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "view_own");
    if (!(await canAccessConversation(ctx, member, conversation))) return [];
    const pending = await pendingFollowUpsForConversation(ctx, args.conversationId);
    const out: {
      _id: Id<"aiFollowUps">;
      taskId: Id<"tasks">;
      title: string;
      dueAt: number;
      status: string;
      note: string | null;
    }[] = [];
    for (const followUp of pending) {
      if (followUp.organizationId !== conversation.organizationId) continue;
      const task = await ctx.db.get(followUp.taskId);
      out.push({
        _id: followUp._id,
        taskId: followUp.taskId,
        title: task?.title ?? "Follow-up",
        dueAt: followUp.dueAt,
        status: followUp.status,
        note: followUp.note ?? null,
      });
    }
    return out;
  },
});

/**
 * "Executar agora". NÃO é atalho: passa pela MESMA cadeia de guardas do `fire`
 * (canal, opt-out, tetos, elegibilidade). A única coisa que ele pula é a janela
 * de silêncio — quem clicou é uma pessoa, e a decisão é dela.
 */
export const runNow = mutation({
  args: { followUpId: v.id("aiFollowUps") },
  returns: v.object({ ok: v.boolean(), reason: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const followUp = await ctx.db.get(args.followUpId);
    if (!followUp) return { ok: false, reason: "Follow-up não encontrado" };
    // Dois gates: mexer na tarefa E poder falar com o cliente — "Executar
    // agora" dispara uma mensagem no WhatsApp, não é só editar uma tarefa.
    await requirePermission(ctx, followUp.organizationId, "tasks", "edit_own");
    const member = await requirePermission(ctx, followUp.organizationId, "inbox", "reply");
    const followUpConversation = await ctx.db.get(followUp.conversationId);
    if (followUpConversation) await assertConversationAccess(ctx, member, followUpConversation);
    const followUpTask = await ctx.db.get(followUp.taskId);
    if (followUpTask) await assertTaskAccess(ctx, member, followUpTask);
    const org = await ctx.db.get(followUp.organizationId);
    if (!orgAiActive(org)) return { ok: false, reason: "A IA da organização não está ativa" };
    if (isTerminalFollowUp(followUp.status)) {
      return { ok: false, reason: "Este follow-up já foi encerrado" };
    }
    if (followUp.status !== "scheduled") {
      return { ok: false, reason: "A IA já está processando este follow-up" };
    }
    const result = await fireCore(ctx, args.followUpId, { manual: true });
    const conversation = await ctx.db.get(followUp.conversationId);
    return {
      ok: result.ok,
      // "adiado_fila_ocupada" → "a conversa ficou ocupada…": o prefixo é
      // controle interno e não pode vazar para a tela.
      reason: result.reason
        ? describeFollowUpReason(
            result.reason.replace(/^adiad[oa]_/, ""),
            channelDisplayName(null, conversation?.channel)
          )
        : null,
    };
  },
});

/** "Não executar automaticamente": vira tarefa comum, sem selo de IA. */
export const cancelAuto = mutation({
  args: { followUpId: v.id("aiFollowUps") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const followUp = await ctx.db.get(args.followUpId);
    if (!followUp) return null;
    const member = await requirePermission(ctx, followUp.organizationId, "tasks", "edit_own");
    await assertConversationIdAccess(ctx, member, followUp.conversationId);
    // Carteira: desligar a execução automática é mexer na tarefa — precisa vê-la.
    const followUpTask = await ctx.db.get(followUp.taskId);
    if (followUpTask) await assertTaskAccess(ctx, member, followUpTask);
    if (isTerminalFollowUp(followUp.status)) return null;
    await resolveFollowUpOutcome(ctx, followUp._id, {
      kind: "canceled",
      reason: `execução automática desligada por ${member.name}`,
      reassignTo: member._id,
    });
    return null;
  },
});

/** Botão "IA executa" numa tarefa atribuída ao atendente. */
export const adoptTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.union(
    v.object({ ok: v.literal(true), followUpId: v.id("aiFollowUps") }),
    v.object({ ok: v.literal(false), reason: v.string() })
  ),
  handler: async (ctx, args) => {
    const task = await ctx.db.get(args.taskId);
    if (!task) return { ok: false as const, reason: "Tarefa não encontrada" };
    // Adotar ARMA um envio automático ao cliente — mesmo par de gates do runNow.
    await requirePermission(ctx, task.organizationId, "tasks", "edit_own");
    const member = await requirePermission(ctx, task.organizationId, "inbox", "reply");
    // Carteira: além da conversa (conferida no core), a própria tarefa precisa estar visível.
    await assertTaskAccess(ctx, member, task);
    const org = await ctx.db.get(task.organizationId);
    if (!orgAiActive(org)) {
      return { ok: false as const, reason: "A IA da organização não está ativa" };
    }
    return await adoptTaskCore(ctx, { taskId: args.taskId, member });
  },
});
