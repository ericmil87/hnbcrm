/**
 * Agenda v2 — lembrete ao cliente (melhorias B2, item 9): decisão e envio de UM lembrete. Reaproveita do aviso ao cliente (#227)
 * só as peças estáveis: `resolveCustomerChannel` (conversa apta + elegibilidade: não é cliente, opt-out, sem identidade,
 * grupo, janela de 24 h, conector) e a porta de saída `scheduleOutboundDispatch`. Nada da fila/fusão do aviso é usado.
 *
 * IDEMPOTÊNCIA: a linha `schedReminders` (chave `reminderDedupeKey`) nasce NA MESMA transação que grava a mensagem e agenda
 * o despacho; quem acha a linha não faz nada. Dois jobs, continuação reexecutada ou retry de OCC = no máximo um lembrete
 * de cada tipo (a leitura da chave entra no conjunto de leitura da transação: a segunda a confirmar re-executa e acha a linha).
 *
 * A mensagem sai como a do aviso: saída da EMPRESA (`senderType: "human"`, sem `senderId`) com `metadata.schedNotice`
 * (o Atendente a ignora no `humano_respondeu` e no follow-up, a interpretação do C1 também; não conta como primeira resposta,
 * não pausa nem assume a conversa). Este arquivo escreve só `schedReminders`, mensagens e conversa: nunca em agendamentos
 * (guard `schedulingPort.test.ts`). A confirmação de presença por resposta (bloco 3) muda o agendamento SÓ pela porta
 * (`setAppointmentStatusCore`, ator `system`/`reminder_reply`) e responde ao cliente por esta mesma porta de mensagem.
 *
 * Janela de segundos: a revalidação e a mensagem saem na MESMA transação; o despacho ao bridge é do #227 e não tem gancho de
 * revalidação. FALHA FECHADA: se a conversa escolhida por `resolveCustomerChannel` é da API oficial (ou Instagram/Messenger),
 * grava `official_api_not_supported` sem procurar outra conversa por QR code do mesmo contato.
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type AppointmentDoc, type AppointmentId, setAppointmentStatusCore } from "./schedBookingOps";
import { lastMessagePatchForId } from "./conversationListFields";
import { getLeadRef } from "./leadRef";
import { leadContactPatch } from "./leadContact";
import { withMessageSearch } from "./messageSearch";
import { modulesOf } from "./orgModules";
import { scheduleOutboundDispatch } from "./outboundDispatch";
import { outboundBlockedFor } from "./readOnly";
import { appointmentLabel } from "./schedBookingEffects";
import { customerMessagesDisabledByEnv } from "./schedCustomerNotice";
import { resolveCustomerChannel } from "./schedCustomerNoticeOps";
import { presenceConfirmAnswer } from "./schedIntent";
import {
  buildPresenceConfirmedText,
  buildReminderText,
  PRESENCE_PROMPT,
  RECENT_CHANGE_NOTICE_MS,
  hoursBeforeTimingOk,
  otherReminderBlocks,
  isLastChance,
  REMINDER_KIND_LABEL,
  REMINDER_RETRYABLE_REASONS,
  REMINDER_REASON_LABEL,
  REMINDER_SKIP_REASONS,
  reminderDedupeKey,
  reminderMoment,
  type ReminderKind,
  type ReminderSkipReason,
  reminderWindows,
  remindersDisabledByEnv,
} from "./schedReminder";
import { isDeadQueueItem } from "./aiQueueZombies";
import { loadConversationState, pendingCancelOf } from "./schedAiState";
import { normalizeAppointmentId, readPartyAppointments } from "./schedRead";
import { resolveSchedSettings } from "./schedSettingsDefaults";
import { assertValidTimezone } from "./schedTime";
import { scheduleWebhookEvent } from "./webhookDispatch";

/** Tamanho máximo de um grupo lido pelo índice `by_organization_and_partyKey`. */
const PARTY_SCAN = 50;
/** Estados que recebem lembrete (`pending_approval`, cancelado, faltou, atendido, remarcado e chegou ficam de fora). */
export const REMINDER_STATUSES = ["scheduled", "confirmed"] as const;
const isReminderStatus = (s: string) => (REMINDER_STATUSES as readonly string[]).includes(s);

export type ReminderOutcome = "sent" | "skipped" | "noop";

function asReminderReason(reason: string): ReminderSkipReason {
  return (REMINDER_SKIP_REASONS as readonly string[]).includes(reason) ? (reason as ReminderSkipReason) : "channel_unsupported";
}

/**
 * Decide e envia o lembrete `kind` do agendamento. Reconfere TUDO agora (interruptor global, módulo, aceite, tipo ligado,
 * estado, faixa de início da passada, grupo, modo leitura, contato e canal). Só o conector por QR code (`bridge`) envia.
 */
export async function sendReminderCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; appointmentId: AppointmentId; kind: ReminderKind; now: number }
): Promise<ReminderOutcome> {
  const { organizationId, kind, now } = args;
  if (remindersDisabledByEnv()) return "noop";
  const org = await ctx.db.get(organizationId);
  if (!org || !modulesOf(org).scheduling) return "noop";
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
  const rem = resolveSchedSettings(settingsDoc).reminders;
  if (!rem.enabled) return "noop";
  if (kind === "day_before" ? !rem.dayBefore : rem.hoursBefore === undefined) return "noop";

  const appt = await ctx.db.get(args.appointmentId);
  if (!appt || appt.organizationId !== organizationId || !isReminderStatus(appt.status) || appt.needsAttention) return "noop";
  let tz: string;
  try {
    tz = assertValidTimezone(org.settings.timezone);
  } catch {
    return "noop"; // fuso inválido: não envia e não grava (a configuração da org é que precisa de conserto)
  }
  const win = reminderWindows({ now, tz, dayBefore: rem.dayBefore, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore }).find(
    (w) => w.kind === kind && appt.startTime >= w.from && appt.startTime <= w.to
  );
  if (!win) return "noop"; // inclui o horário de silêncio (08:00-21:00): a próxima passada ativa pega

  // Grupo: UM lembrete para o titular (quem tem contato), citando quantas pessoas. Acompanhante sem contato: nada.
  let titular = appt;
  let size = 1;
  if (appt.partyKey) {
    const partyKey = appt.partyKey;
    const rows = await readPartyAppointments(ctx, organizationId, partyKey, PARTY_SCAN);
    const party = rows.filter((r) => r.startTime === appt.startTime && isReminderStatus(r.status) && !r.needsAttention);
    titular = party.find((r) => r.contactId !== undefined) ?? appt;
    size = Math.max(1, party.length);
  }
  const dedupeKey = reminderDedupeKey({ appointmentId: titular._id, partyKey: appt.partyKey, startTime: appt.startTime, kind });
  const existing = await ctx.db.query("schedReminders").withIndex("by_organization_and_dedupe_key", (q) => q.eq("organizationId", organizationId).eq("dedupeKey", dedupeKey)).first();
  if (existing) return "noop";

  const base = {
    organizationId,
    appointmentId: titular._id,
    kind,
    dedupeKey,
    ...(appt.partyKey ? { groupKey: appt.partyKey } : {}),
    startTime: appt.startTime,
    createdAt: now,
  };
  const audit = async (sent: boolean, reminderId: Id<"schedReminders">, extra: { reason?: ReminderSkipReason; channel?: string; conversationId?: Id<"conversations"> }) => {
    const what = REMINDER_KIND_LABEL[kind];
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "schedAppointment",
      entityId: titular._id,
      action: "update",
      actorType: "system",
      metadata: {
        via: "reminder",
        statusChange: false,
        reminderId,
        reminder: { sent, kind, ...(extra.reason ? { reason: extra.reason } : {}), ...(extra.conversationId ? { conversationId: extra.conversationId } : {}), ...(extra.channel ? { channel: extra.channel } : {}) },
      },
      description: sent ? `Cliente lembrado pelo ${extra.channel ?? "WhatsApp"} (${what})` : `Cliente não lembrado (${what}): ${REMINDER_REASON_LABEL[extra.reason ?? "channel_unsupported"]}`,
      severity: "low",
      createdAt: now,
    });
  };
  const skip = async (reason: ReminderSkipReason): Promise<ReminderOutcome> => {
    // Falha passageira (canal caído, modo leitura) com outra passada pela frente: sem linha, tenta de novo.
    if (
      REMINDER_RETRYABLE_REASONS.has(reason) &&
      !isLastChance({ kind, mode: win.mode, now, startTime: appt.startTime, tz, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore })
    ) {
      return "noop";
    }
    const id = await ctx.db.insert("schedReminders", { ...base, status: "skipped", reason });
    await audit(false, id, { reason });
    return "skipped";
  };

  const moment = reminderMoment({ kind, startTime: appt.startTime, tz, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore });
  // Um lembrete por horário: o OUTRO tipo já saiu (leitura exata pela chave, sem varredura).
  const otherKind: ReminderKind = kind === "day_before" ? "hours_before" : "day_before";
  const other = await ctx.db
    .query("schedReminders")
    .withIndex("by_organization_and_dedupe_key", (q) =>
      q.eq("organizationId", organizationId).eq("dedupeKey", reminderDedupeKey({ appointmentId: titular._id, partyKey: appt.partyKey, startTime: appt.startTime, kind: otherKind }))
    )
    .first();
  // Um lembrete por horário: o outro tipo já saiu. Exceção: o "horas antes" no DIA do atendimento (texto "hoje").
  if (otherReminderBlocks({ kind, otherSent: other?.status === "sent", now, startTime: appt.startTime, tz })) return await skip("already_reminded");
  if (titular.createdAt > moment) return await skip("booked_after_reminder_time");
  // Nada retroativo: o momento já tinha passado quando o lembrete foi ligado/alterado.
  const from = kind === "day_before" ? rem.dayBeforeFrom : rem.hoursBeforeFrom;
  if (from !== undefined && moment < from) return await skip("before_activation");
  // "N horas antes" com o momento no silêncio só envia na passada `shift` (a última ativa antes dele); numa normal já passou.
  // Exceção: momento entre 07:00 e 08:00 (a passada deslocada não o cobre): a primeira passada da manhã manda.
  if (kind === "hours_before" && !hoursBeforeTimingOk({ mode: win.mode, moment, tz })) return await skip("quiet_hours");
  // Ordem certa: aviso de mudança DESTE horário ainda PENDENTE (na janela de entrega) = o lembrete espera a próxima passada
  // (nada gravado). Na última passada que ainda cobre o horário, segue a regra de sempre (não perde o lembrete).
  if (
    (await pendingChangeNotice(ctx, titular)) &&
    !isLastChance({ kind, mode: win.mode, now, startTime: appt.startTime, tz, dayBeforeAtMin: rem.dayBeforeAtMin, hoursBefore: rem.hoursBefore })
  ) {
    return "noop";
  }
  // Duas mensagens automáticas seguidas não: aviso de mudança DESTE horário enviado há pouco (o cliente acabou de ler a data).
  if (await recentChangeNoticeSent(ctx, titular, now)) return await skip("recent_change_notice");
  if (outboundBlockedFor(org, now)) return await skip("plan_readonly");
  const ch = await resolveCustomerChannel(ctx, { org, contactId: titular.contactId, conversationId: titular.conversationId, now });
  if (!ch.ok) return await skip(asReminderReason(ch.reason));
  // Só o conector por QR code (bridge): fora da janela de 24 h a API oficial exigiria template (não nesta rodada).
  if (ch.transport !== "bridge") return await skip("official_api_not_supported");

  // Interruptor único de emergência (env): na porta de envio, depois de toda a decisão; a linha fica `globally_disabled`
  // (idempotência: suspender não acumula lembretes para sair juntos depois).
  if (customerMessagesDisabledByEnv()) return await skip("globally_disabled");

  const contact = titular.contactId ? await ctx.db.get(titular.contactId) : null;
  // Bloco 3: pergunta canônica só para horário de UMA pessoa ainda não confirmado (grupo: uma pessoa não confirma pelas outras;
  // já confirmado: o segundo lembrete sai sem a pergunta). Desligado = texto e metadata de sempre.
  const conversation: Doc<"conversations"> = ch.conversation;
  // Conversa EM ANDAMENTO (cancelamento pendente, Atendente na fila, fala visível nas últimas 3 h): o lembrete sai SEM a pergunta. Um
  // "sim" logo depois pode responder a outra coisa (a pergunta de cancelamento, uma oferta) e não pode virar confirmação de presença.
  const presencePrompt =
    rem.confirmByReply && !appt.partyKey && size === 1 && titular.status === "scheduled" && !(await conversationBusyForPrompt(ctx, conversation._id, now));
  const content = buildReminderText({
    kind,
    ...(contact?.firstName ? { firstName: contact.firstName } : {}),
    serviceName: appt.serviceName,
    startTime: appt.startTime,
    partySize: size,
    now,
    tz,
    ...(presencePrompt ? { presencePrompt: true } : {}),
  });
  const messageId = await insertAgendaMessage(ctx, {
    org,
    conversation,
    content,
    metadata: {
      schedNotice: { event: `reminder_${kind}`, appointmentId: titular._id, ...(presencePrompt ? { presencePrompt: true, startTime: titular.startTime } : {}) },
      scheduled: true,
    },
    activity: { content: `Cliente lembrado pelo ${ch.channel}: horário ${appointmentLabel(titular, tz)}`, appointmentId: titular._id },
    automated: "agenda_reminder",
    now,
  });
  const reminderId = await ctx.db.insert("schedReminders", { ...base, status: "sent", conversationId: conversation._id, messageId, channel: ch.channel });
  await audit(true, reminderId, { channel: ch.channel, conversationId: conversation._id });
  return "sent";
}

/**
 * Aviso de mudança (`schedCustomerNotices`) do MESMO agendamento (ou do grupo no mesmo início) ainda `pending` (na janela de
 * entrega): o lembrete espera. Leituras exatas por índice, no máximo 10 linhas cada.
 */
async function pendingChangeNotice(ctx: MutationCtx, a: AppointmentDoc): Promise<boolean> {
  const pending = (r: Doc<"schedCustomerNotices">) => r.organizationId === a.organizationId && r.status === "pending";
  const own = await ctx.db.query("schedCustomerNotices").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).order("desc").take(10);
  if (own.some(pending)) return true;
  const partyKey = a.partyKey;
  if (!partyKey) return false;
  const party = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_organization_and_group_key", (q) => q.eq("organizationId", a.organizationId).eq("groupKey", partyKey))
    .order("desc")
    .take(10);
  return party.some((r) => r.startTime === a.startTime && pending(r));
}

/**
 * Aviso de mudança (`schedCustomerNotices`, linha `sent`) do MESMO agendamento (ou do mesmo grupo no mesmo início) com `decidedAt`
 * nas últimas `RECENT_CHANGE_NOTICE_MS`. Leituras exatas por índice, no máximo 10 linhas cada (as mais novas primeiro).
 */
async function recentChangeNoticeSent(ctx: MutationCtx, a: AppointmentDoc, now: number): Promise<boolean> {
  const since = now - RECENT_CHANGE_NOTICE_MS;
  const recent = (r: Doc<"schedCustomerNotices">) => r.organizationId === a.organizationId && r.status === "sent" && (r.decidedAt ?? r.createdAt) >= since;
  const own = await ctx.db.query("schedCustomerNotices").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).order("desc").take(10);
  if (own.some(recent)) return true;
  const partyKey = a.partyKey;
  if (!partyKey) return false;
  const party = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_organization_and_group_key", (q) => q.eq("organizationId", a.organizationId).eq("groupKey", partyKey))
    .order("desc")
    .take(10);
  return party.some((r) => r.startTime === a.startTime && recent(r));
}

/**
 * Grava a mensagem da agenda ao cliente (saída da EMPRESA, `senderType: "human"` sem `senderId`), atualiza conversa e lead, registra a
 * atividade e o `message.sent` e agenda o despacho pela porta `scheduleOutboundDispatch`. Usada pelo lembrete e pela resposta da
 * confirmação de presença (bloco 3). Não grava `firstResponseAt`, não pausa nem assume a conversa.
 */
async function insertAgendaMessage(
  ctx: MutationCtx,
  args: {
    org: Doc<"organizations">;
    conversation: Doc<"conversations">;
    content: string;
    metadata: Record<string, unknown>;
    activity: { content: string; appointmentId: AppointmentId };
    automated: "agenda_reminder" | "agenda_presence";
    /**
     * Bloco 3: a mensagem RESPONDE à última do cliente (a confirmação de presença): a prévia/direção da lista passa a ser ela, como na
     * resposta da IA ou da equipe. A contagem de não lidas não muda (nenhuma resposta a zera; só abrir a conversa). Ausente = aviso/lembrete.
     */
    answersInbound?: boolean;
    now: number;
  }
): Promise<Id<"messages">> {
  const { conversation, now } = args;
  // LEMBRETE não reordena o inbox (decisão de produto, acertos): não sobe `lastMessageAt` nem troca a prévia/direção; dezenas
  // de lembretes por passada subiam dezenas de conversas paradas. A resposta "Presença confirmada" responde a um ato do
  // cliente e segue como antes. Conversa sem nenhuma data ainda ganha `lastMessageAt` (senão some do fim da lista).
  const reorders = args.automated !== "agenda_reminder";
  // leadContact: automated
  const messageId = await ctx.db.insert(
    "messages",
    withMessageSearch({
      organizationId: conversation.organizationId,
      conversationId: conversation._id,
      leadId: conversation.leadId,
      direction: "outbound",
      senderType: "human",
      content: args.content,
      contentType: "text",
      isInternal: false,
      metadata: args.metadata,
      createdAt: now,
    })
  );
  await ctx.db.patch(conversation._id, {
    ...(reorders || conversation.lastMessageAt === undefined ? { lastMessageAt: now } : {}),
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    // Como o aviso: não é resposta da equipe; se a última mensagem era do cliente, a prévia/direção da lista não muda.
    ...(!reorders || (conversation.lastMessageDirection === "inbound" && args.answersInbound !== true) ? {} : await lastMessagePatchForId(ctx, conversation, messageId)),
  });
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead && lead.organizationId === conversation.organizationId) {
    // Carimbo de contato (lib/leadContact): mensagem da agenda é automática, nunca contato da equipe.
    await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now, ...leadContactPatch(lead, { by: "automated", at: now }) });
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: lead._id,
      type: "message_sent",
      actorType: "system",
      content: args.activity.content,
      metadata: { conversationId: conversation._id, appointmentId: args.activity.appointmentId, schedNotice: true },
      createdAt: now,
    });
  }
  await scheduleWebhookEvent(ctx, {
    organizationId: conversation.organizationId,
    event: "message.sent",
    payload: {
      messageId,
      conversationId: conversation._id,
      ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
      channel: conversation.channel,
      senderType: "human",
      automated: args.automated,
    },
  });
  await scheduleOutboundDispatch(ctx, conversation, messageId, { org: args.org });
  return messageId;
}

// ---------------------------------------------------------------------------
// Bloco 3: o cliente confirma presença respondendo SIM ao lembrete
// ---------------------------------------------------------------------------

/** Mensagens lidas para trás a partir da resposta (pulando notas internas) até achar a anterior visível ao cliente. */
const PRESENCE_SCAN = 10;
const REMINDER_EVENTS = new Set(["reminder_day_before", "reminder_hours_before"]);
/**
 * Conversa "em andamento": houve fala visível (cliente, IA ou equipe; avisos/lembretes da agenda não contam) até 3 h antes. O lembrete
 * que cai nela sai SEM a pergunta (um "sim" logo depois pode responder a outra pergunta), e a resposta não confirma.
 */
export const PRESENCE_QUIET_MS = 3 * 60 * 60 * 1000;
/** Mensagens lidas na janela de silêncio; lote cheio só de notas/avisos = trata como em andamento (fail-closed). */
const QUIET_SCAN = 20;
/** Mensagens lidas depois da resposta para não responder duas vezes à mesma confirmação. */
const REPLY_SCAN = 20;

type ReadCtx = QueryCtx | MutationCtx;
type NoticeMark = { event?: unknown; appointmentId?: unknown; presencePrompt?: unknown; startTime?: unknown };
const noticeOf = (m: Doc<"messages"> | undefined): NoticeMark | undefined => (m?.metadata as { schedNotice?: NoticeMark } | undefined)?.schedNotice;

/** Houve fala VISÍVEL (não interna, não aviso da agenda) com `createdAt` em `[from, to)`? Lote cheio sem achar = sim (fail-closed). */
async function visibleTalkBetween(ctx: ReadCtx, conversationId: Id<"conversations">, from: number, to: number): Promise<boolean> {
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).gte("createdAt", from).lt("createdAt", to))
    .order("desc")
    .take(QUIET_SCAN);
  if (rows.some((m) => m.isInternal !== true && noticeOf(m) === undefined)) return true;
  return rows.length === QUIET_SCAN;
}

/** Intenção de cancelamento da IA (#231) ainda viva nesta conversa: um "sim" agora é dela. */
async function pendingCancelAlive(ctx: ReadCtx, conversationId: Id<"conversations">, now: number): Promise<boolean> {
  const intent = pendingCancelOf(await loadConversationState(ctx, conversationId));
  return intent !== null && now < intent.expiresAt;
}

/**
 * ENVIO: a conversa está em andamento e o lembrete deve sair SEM a pergunta? Cancelamento pendente vivo, Atendente na fila
 * (`pending`/`processing`) ou fala visível nas últimas `PRESENCE_QUIET_MS`.
 */
async function conversationBusyForPrompt(ctx: MutationCtx, conversationId: Id<"conversations">, now: number): Promise<boolean> {
  if (await pendingCancelAlive(ctx, conversationId, now)) return true;
  for (const status of ["pending", "processing"] as const) {
    const queued = await ctx.db.query("aiReplyQueue").withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", status)).first();
    // Item morto (zumbi) não é conversa em andamento: `lib/aiQueueZombies.ts`.
    if (queued && !isDeadQueueItem(queued, now)) return true;
  }
  return await visibleTalkBetween(ctx, conversationId, now - PRESENCE_QUIET_MS, now + 1);
}

/** Por que a resposta NÃO confirmou (só log/teste; nada é gravado com isto). */
export type PresenceSkipReason = "not_an_answer" | "off" | "not_a_reply_to_prompt" | "not_eligible";
/**
 * Resultado da tentativa. `confirmed` / `already_confirmed` (a equipe tinha confirmado; a resposta saiu igual) / `already_replied`: o
 * cliente ouviu a resposta, a IA não responde a este "sim". `confirmed_no_reply`: confirmado, mas a resposta não pôde sair na mesma
 * conversa: a mensagem segue ao Atendente (o envelope traz `confirmed` e o guard aceita a IA dizer isso).
 */
export type PresenceOutcome = "confirmed" | "already_confirmed" | "already_replied" | "confirmed_no_reply" | PresenceSkipReason;

export type PresencePlan =
  | { ok: true; org: Doc<"organizations">; appointment: AppointmentDoc; conversation: Doc<"conversations">; tz: string; reply: Doc<"messages">; alreadyConfirmed: boolean }
  | { ok: false; reason: PresenceSkipReason };

/**
 * SÓ LEITURA. A mensagem `messageId` do cliente confirma presença? Tudo tem de valer ao mesmo tempo (desenho determinístico, como a
 * confirmação de cancelamento do #231; nenhum modelo decide):
 *  1. texto (não áudio/imagem) INTEIRO da lista branca fechada `presenceConfirmAnswer`;
 *  2. a mensagem VISÍVEL imediatamente anterior à resposta (notas internas puladas) é o lembrete desta porta com a marca
 *     `schedNotice.presencePrompt` e o texto terminando com `PRESENCE_PROMPT` (qualquer outra fala no meio invalida: é a PRIMEIRA resposta).
 *     Lido DEPOIS de org/configuração: com a função desligada o "sim" custa 2 leituras pequenas (org + `schedSettings`), sem
 *     módulo 1, e nenhuma mensagem é lida;
 *  3. a conversa estava PARADA quando o lembrete saiu (nenhuma fala visível nas `PRESENCE_QUIET_MS` antes dele: reconfere a regra do envio
 *     contra corrida) e não há cancelamento pendente vivo da IA (o "sim" seria a resposta à pergunta de cancelamento);
 *  4. módulo ligado, interruptor `AGENDA_REMINDERS_DISABLED` desligado, `reminders.confirmByReply` efetivo; conversa 1:1 da org;
 *  5. o agendamento da MARCA (dois horários no mesmo dia: vale o do lembrete), da org, do MESMO contato da conversa, `scheduled` (ou já
 *     `confirmed` pela equipe: `alreadyConfirmed`), sem grupo, sem `needsAttention`, mesmo início da marca e ainda no futuro.
 */
export async function planPresenceConfirm(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; messageId: Id<"messages">; now: number }
): Promise<PresencePlan> {
  // Org e configuração ANTES das mensagens (caminho quente: o gancho roda em todo "sim" recebido em toda org). Org sem a função =
  // 2 leituras pequenas (org + `schedSettings`), sem módulo = 1; as mensagens só são lidas com a função efetiva.
  if (remindersDisabledByEnv()) return { ok: false, reason: "off" };
  const org = await ctx.db.get(args.organizationId);
  if (!org || !modulesOf(org).scheduling) return { ok: false, reason: "off" };
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId)).first();
  if (!resolveSchedSettings(settingsDoc).reminders.confirmByReply) return { ok: false, reason: "off" };
  let tz: string;
  try {
    tz = assertValidTimezone(org.settings.timezone);
  } catch {
    return { ok: false, reason: "off" };
  }

  const reply = await ctx.db.get(args.messageId);
  if (!reply || reply.organizationId !== args.organizationId || reply.direction !== "inbound" || reply.isInternal) return { ok: false, reason: "not_an_answer" };
  if ((reply.contentType ?? "text") !== "text" || !presenceConfirmAnswer(reply.content)) return { ok: false, reason: "not_an_answer" };

  const before = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", reply.conversationId).lte("createdAt", reply.createdAt))
    .order("desc")
    .take(PRESENCE_SCAN + 1);
  const prev = before.find((m) => m._id !== reply._id && m.isInternal !== true);
  // A pergunta respondida: o próprio lembrete ou, logo depois dele, a pergunta de presença da IA (`schedPresenceAsk`, texto do servidor)
  // sobre o MESMO agendamento do lembrete. Qualquer outra fala (outra pergunta da IA, da equipe, outro aviso) = não é resposta.
  let reminder: Doc<"messages"> | null = prev && isPromptReminder(prev) ? prev : null;
  if (!reminder && prev && isPresenceAsk(prev)) {
    const ask = askOf(prev)!;
    const r = await reminderBeforeAsk(ctx, reply.conversationId, prev.createdAt, prev._id);
    // `startTime` é redundante hoje (só falas do cliente entre os dois e `reminderAppointment` reconfere o início); fica como cinto barato.
    if (r && noticeOf(r)?.appointmentId === ask.appointmentId && noticeOf(r)?.startTime === ask.startTime) reminder = r;
  }
  if (!reminder) return { ok: false, reason: "not_a_reply_to_prompt" };
  const conversation = await ctx.db.get(reply.conversationId);
  if (!conversation || conversation.organizationId !== args.organizationId || conversation.kind === "group") return { ok: false, reason: "not_a_reply_to_prompt" };
  const found = await reminderAppointment(ctx, { organizationId: args.organizationId, conversation, reminder, now: args.now });
  if (!found.ok) return found;
  return { ok: true, org, appointment: found.appointment, conversation, tz, reply, alreadyConfirmed: found.appointment.status === "confirmed" };
}

/** O lembrete desta porta COM a pergunta de presença (marca `presencePrompt` e texto terminando com `PRESENCE_PROMPT`). */
function isPromptReminder(m: Doc<"messages">): boolean {
  const notice = noticeOf(m);
  return (
    m.direction === "outbound" &&
    notice !== undefined &&
    notice.presencePrompt === true &&
    typeof notice.event === "string" &&
    REMINDER_EVENTS.has(notice.event) &&
    typeof notice.appointmentId === "string" &&
    m.content.endsWith(PRESENCE_PROMPT)
  );
}

/** Marca da pergunta de presença feita pela IA (`askPresenceConfirmation`): só o commit da resposta da IA grava, com o texto do servidor. */
export type PresenceAskMark = { appointmentId: string; startTime: number };
const askOf = (m: Doc<"messages">): PresenceAskMark | undefined => {
  const a = (m.metadata as { schedPresenceAsk?: { appointmentId?: unknown; startTime?: unknown } } | undefined)?.schedPresenceAsk;
  return a && typeof a.appointmentId === "string" && typeof a.startTime === "number" ? { appointmentId: a.appointmentId, startTime: a.startTime } : undefined;
};
function isPresenceAsk(m: Doc<"messages">): boolean {
  return m.direction === "outbound" && m.senderType === "ai" && askOf(m) !== undefined && m.content.endsWith(PRESENCE_PROMPT);
}

/**
 * O lembrete com a pergunta, imediatamente antes da pergunta da IA em `askAt`: entre os dois só falas do CLIENTE (ao menos uma; notas internas
 * puladas). Qualquer outra saída no meio (equipe, IA, outro aviso) = `null`.
 */
async function reminderBeforeAsk(ctx: ReadCtx, conversationId: Id<"conversations">, askAt: number, askId?: Id<"messages">): Promise<Doc<"messages"> | null> {
  // `lte`: a pergunta pode ter o MESMO `createdAt` da fala do cliente (mesmo milissegundo); a própria pergunta é pulada pelo id.
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).lte("createdAt", askAt))
    .order("desc")
    .take(PRESENCE_SCAN + 1);
  let sawClient = false;
  for (const m of rows) {
    if (m._id === askId || m.isInternal === true) continue;
    if (m.direction === "inbound") {
      sawClient = true;
      continue;
    }
    return sawClient && isPromptReminder(m) ? m : null;
  }
  return null;
}

/**
 * Regras do agendamento do lembrete `reminder` (as mesmas para o "sim" ao lembrete, o "sim" à pergunta da IA e a própria pergunta):
 * conversa parada quando o lembrete saiu (nenhuma fala visível nas `PRESENCE_QUIET_MS` antes dele) e sem cancelamento pendente vivo (revisão
 * do #251); agendamento da marca, da org, do MESMO contato do lead da conversa, `scheduled` (ou `confirmed`), sem grupo, sem
 * `needsAttention`, mesmo início da marca e ainda no futuro.
 */
async function reminderAppointment(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; conversation: Doc<"conversations">; reminder: Doc<"messages">; now: number }
): Promise<{ ok: true; appointment: AppointmentDoc } | { ok: false; reason: PresenceSkipReason }> {
  const { conversation, reminder } = args;
  const notice = noticeOf(reminder)!;
  // Conversa em andamento: o "sim" pode responder a outra pergunta (cancelamento pendente, oferta da IA, pergunta da equipe).
  if (await pendingCancelAlive(ctx, conversation._id, args.now)) return { ok: false, reason: "not_eligible" };
  if (await visibleTalkBetween(ctx, conversation._id, reminder.createdAt - PRESENCE_QUIET_MS, reminder.createdAt)) return { ok: false, reason: "not_eligible" };
  const apptId = normalizeAppointmentId(ctx.db, notice.appointmentId as string);
  const appt = apptId ? await ctx.db.get(apptId) : null;
  if (!appt || appt.organizationId !== args.organizationId) return { ok: false, reason: "not_eligible" };
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead || lead.organizationId !== args.organizationId || !lead.contactId || appt.contactId !== lead.contactId) return { ok: false, reason: "not_eligible" };
  if ((appt.status !== "scheduled" && appt.status !== "confirmed") || appt.partyKey || appt.needsAttention || appt.startTime !== notice.startTime || appt.startTime <= args.now) {
    return { ok: false, reason: "not_eligible" };
  }
  return { ok: true, appointment: appt };
}

/**
 * Tool `askPresenceConfirmation` (simulação de 11/12): a ÚLTIMA saída visível da conversa é o lembrete com a pergunta, o cliente respondeu
 * depois dele (só falas do cliente desde então) e o agendamento ainda vale pelas mesmas regras do "sim" (`reminderAppointment`). Só leitura.
 * `ok` traz o agendamento (a pergunta é montada pelo chamador); confirmado pela equipe = `already_confirmed`.
 */
export async function presenceAskTarget(
  ctx: ReadCtx,
  args: { organizationId: Id<"organizations">; conversationId: Id<"conversations">; now: number }
): Promise<{ ok: true; appointment: AppointmentDoc } | { ok: false; reason: PresenceSkipReason | "already_confirmed" }> {
  if (remindersDisabledByEnv()) return { ok: false, reason: "off" };
  const conversation = await ctx.db.get(args.conversationId);
  if (!conversation || conversation.organizationId !== args.organizationId || conversation.kind === "group") return { ok: false, reason: "not_a_reply_to_prompt" };
  const reminder = await reminderBeforeAsk(ctx, args.conversationId, args.now);
  if (!reminder) return { ok: false, reason: "not_a_reply_to_prompt" };
  const found = await reminderAppointment(ctx, { organizationId: args.organizationId, conversation, reminder, now: args.now });
  if (!found.ok) return found;
  if (found.appointment.status === "confirmed") return { ok: false, reason: "already_confirmed" };
  return found;
}

/**
 * Gancho do recebimento (`conversations.internalReceiveMessage`), ANTES de enfileirar o Atendente. Custo zero (nenhuma leitura) para
 * qualquer mensagem fora da lista branca. Se a leitura diz que a resposta confirma, agenda `internalConfirmPresenceFromReply` e devolve
 * `true`: quem chama NÃO enfileira o Atendente para esta mensagem (a função agendada o enfileira se, relida, a confirmação não
 * acontecer ou a resposta não puder sair). Nunca lança: erro = `false` (fluxo normal).
 */
export async function maybeSchedulePresenceConfirm(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; messageId: Id<"messages">; content: string; contentType: string | undefined; enqueueAi: boolean; now: number }
): Promise<boolean> {
  if ((args.contentType ?? "text") !== "text" || !presenceConfirmAnswer(args.content)) return false;
  try {
    const plan = await planPresenceConfirm(ctx, args);
    if (!plan.ok) return false;
    await ctx.scheduler.runAfter(0, internal.schedulingReminders.internalConfirmPresenceFromReply, {
      organizationId: args.organizationId,
      messageId: args.messageId,
      enqueueAi: args.enqueueAi,
    });
    return true;
  } catch (e) {
    console.warn(`[sched-presence] gancho org=${args.organizationId} error=${e instanceof Error ? e.name : typeof e}`);
    return false;
  }
}

/**
 * Confirma a presença pela PORTA (`setAppointmentStatusCore` → `confirmed`, ator `system`/`reminder_reply`: carimbo `clientConfirmedAt`,
 * auditoria com `statusChange`, atividade, webhook `appointment.confirmed`) e responde ao cliente com o texto do servidor
 * (`buildPresenceConfirmedText`, `schedNotice.event = "presence_confirmed"`) na MESMA conversa, como resposta àquela mensagem (a prévia da
 * lista passa a ser a resposta). Já confirmado pela equipe: só responde (é verdade). Não abre repasse, não pausa a IA e não avisa o
 * profissional. Idempotente: resposta já dada a esta mensagem = `already_replied`, nada sai. Sem canal na mesma conversa (outra conversa,
 * opt-out, desconectado, modo leitura): a confirmação vale, a auditoria registra e o resultado `confirmed_no_reply` devolve a mensagem
 * ao Atendente.
 */
export async function confirmPresenceFromReplyCore(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; messageId: Id<"messages">; now: number }
): Promise<PresenceOutcome> {
  const plan = await planPresenceConfirm(ctx, args);
  if (!plan.ok) return plan.reason;
  const { org, appointment, conversation, tz, reply } = plan;
  const after = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gte("createdAt", reply.createdAt))
    .take(REPLY_SCAN);
  if (after.some((m) => noticeOf(m)?.event === "presence_confirmed" && noticeOf(m)?.appointmentId === appointment._id)) return "already_replied";
  if (!plan.alreadyConfirmed) await setAppointmentStatusCore(ctx, { appointment, actor: { type: "system", via: "reminder_reply" }, to: "confirmed", now: args.now });

  // Interruptor único de emergência: a confirmação vale (é ato do cliente), a resposta automática não sai e a mensagem segue
  // ao Atendente (`confirmed_no_reply`).
  const ch = customerMessagesDisabledByEnv()
    ? ({ ok: false, reason: "globally_disabled" } as const)
    : outboundBlockedFor(org, args.now)
      ? ({ ok: false, reason: "plan_readonly" } as const)
      : await resolveCustomerChannel(ctx, { org, contactId: appointment.contactId, conversationId: conversation._id, now: args.now });
  const sameConversation = ch.ok && ch.conversation._id === conversation._id;
  if (ch.ok && sameConversation) {
    await insertAgendaMessage(ctx, {
      org,
      conversation: (await ctx.db.get(conversation._id))!,
      content: buildPresenceConfirmedText({ serviceName: appointment.serviceName, startTime: appointment.startTime, now: args.now, tz }),
      metadata: { schedNotice: { event: "presence_confirmed", appointmentId: appointment._id } },
      activity: { content: `Cliente confirmou presença pelo ${ch.channel}: horário ${appointmentLabel(appointment, tz)}`, appointmentId: appointment._id },
      automated: "agenda_presence",
      answersInbound: true,
      now: args.now,
    });
  }
  const replyReason = ch.ok ? (sameConversation ? undefined : "other_conversation") : ch.reason;
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "schedAppointment",
    entityId: appointment._id,
    action: "update",
    actorType: "system",
    metadata: {
      via: "reminder",
      statusChange: false,
      presenceReply: { sent: replyReason === undefined, conversationId: conversation._id, ...(plan.alreadyConfirmed ? { alreadyConfirmed: true } : {}), ...(replyReason ? { reason: replyReason } : {}) },
    },
    description:
      replyReason === undefined
        ? "Cliente confirmou presença respondendo ao lembrete; resposta enviada"
        : `Cliente confirmou presença respondendo ao lembrete; resposta não enviada (${replyReason}), mensagem segue para o Atendente`,
    severity: "low",
    createdAt: args.now,
  });
  if (replyReason !== undefined) return "confirmed_no_reply";
  return plan.alreadyConfirmed ? "already_confirmed" : "confirmed";
}
