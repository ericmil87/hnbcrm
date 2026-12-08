/**
 * Agenda v2 — envio da mensagem da agenda ao cliente (item 8). Módulo reutilizável (o lembrete F1 chama o mesmo):
 *
 *  - `resolveCustomerChannel`: conversa APTA do contato (a do agendamento, se válida; senão a 1:1 mais recente num canal
 *    que despacha) + todos os motivos de não envio (lista fechada `CUSTOMER_NOTICE_SKIP_REASONS`). Nunca cria conversa nem
 *    inicia contato por número.
 *  - `planCustomerNotice`: "o cliente SERIA avisado? por qual canal? por que não?" (tela, prévia do Copiloto). Só lê.
 *  - `deliverCustomerNoticeCore`: o envio, idempotente pela linha `schedCustomerNotices` (só `pending` envia; a mesma
 *    transação vira `sent`), pela PORTA de saída (`scheduleOutboundDispatch`), sem falar com o bridge.
 *  - `suppressCustomerNoticesOfAct`: "Não avisar desta vez" (e a sugestão de 1 toque do C1, em que a equipe já falou).
 *
 * A mensagem é gravada como saída da EMPRESA (`senderType: "human"`, o mesmo das outras automáticas: boas-vindas ao lead,
 * agendadas; o schema não tem valor de sistema) sem `senderId`, com `metadata.schedNotice`: não acorda o Atendente (nenhuma
 * saída enfileira a IA), não conta como "humano respondeu" no commit do Atendente nem como fala do time no follow-up
 * (`attendant.ts` ignora `schedNotice`), não passa pela interpretação C1, não conta como primeira resposta, não pausa nem
 * assume a conversa e, se a última mensagem era do cliente, não troca a prévia/direção da lista (a pergunta dele não some).
 *
 * Arquivo que escreve (patch) e por isso NÃO cita o nome da tabela de agendamentos (guard `schedulingPort.test.ts`):
 * tipos `AppointmentDoc`/`AppointmentId` da porta e leitura por `lib/schedRead`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { AppointmentDoc } from "./schedBookingOps";
import { resolveConversationChannelConfig } from "./channelResolve";
import { channelDisplayName, configTransport, type ChannelTransport } from "./channelTransport";
import { isSessionLostState } from "./channelHealthSignals";
import { isOffBusiness } from "./contactRelation";
import { lastMessagePatchForId } from "./conversationListFields";
import { getLeadRef } from "./leadRef";
import { withMessageSearch } from "./messageSearch";
import { META_AI_WINDOW_MARGIN_MS, metaConversationWindow } from "./metaSend";
import { modulesOf } from "./orgModules";
import { scheduleOutboundDispatch } from "./outboundDispatch";
import { DISPATCHING_CHANNELS, outboundBlockedFor } from "./readOnly";
import { appointmentLabel } from "./schedBookingEffects";
import {
  buildCustomerNoticeText,
  CUSTOMER_NOTICE_EVENT_LABEL,
  type CustomerNoticeChannelLabel,
  type CustomerNoticeEvent,
  type CustomerNoticeSkipReason,
  resolveCustomerNotices,
} from "./schedCustomerNotice";
import { noticesCreatedInThisTransaction, recordCustomerNoticeAudit, skipNoticeRow } from "./schedCustomerNoticeQueue";
import { readAppointmentsStartingBetween } from "./schedRead";
import { assertValidTimezone } from "./schedTime";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { isAutomatedSendBlocked, isOptedOutAnySpelling } from "./whatsappCheck";

type ReadCtx = QueryCtx | MutationCtx;

/** Janela de 24 h da API oficial do WhatsApp (a mesma régua do Atendente). */
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
const PARTY_SCAN = 50;
/** Registros de auditoria lidos para achar o ato que o desfazer desfaria (o mesmo teto da porta). */
const UNDO_AUDIT_SCAN = 20;
const LEADS_SCAN = 10;
const CONVERSATIONS_PER_LEAD = 10;

export type ChannelResolution =
  | { ok: true; conversation: Doc<"conversations">; channel: CustomerNoticeChannelLabel; transport: ChannelTransport }
  | { ok: false; reason: CustomerNoticeSkipReason };

const recency = (c: Doc<"conversations">) => c.lastInboundAt ?? c.lastMessageAt ?? c.createdAt;

/**
 * Conversa apta do contato do agendamento e o canal, ou o motivo de não enviar. Regras:
 * contato ausente/de outra org → `no_contact`; "não é cliente" (`isOffBusiness`) → `not_a_client`. Candidatas, nesta ordem:
 * a conversa do agendamento (se 1:1, da org e do MESMO contato) e depois as outras 1:1 do contato, mais recente primeiro
 * (canais que despacham antes). A PRIMEIRA que passa em todas as conferências é a escolhida; se nenhuma passa, vale o motivo
 * da primeira candidata: só grupo → `group_conversation`; nada → `no_conversation`; canal que não despacha →
 * `channel_unsupported`; config inativa/sessão perdida/conexão Meta caída → `channel_disconnected`; API oficial fora da
 * janela (margem de 15 min da IA) → `outside_24h_window`; Instagram/Messenger sem identidade do contato no config →
 * `no_channel_identity` (falha fechado, como o follow-up); opt-out → `opted_out`; "sem WhatsApp" no bridge → `not_on_whatsapp`.
 */
export async function resolveCustomerChannel(
  ctx: ReadCtx,
  args: { org: Doc<"organizations">; contactId: Id<"contacts"> | undefined; conversationId: Id<"conversations"> | undefined; now: number }
): Promise<ChannelResolution> {
  const { org, now } = args;
  if (!args.contactId) return { ok: false, reason: "no_contact" };
  const contact = await ctx.db.get(args.contactId);
  if (!contact || contact.organizationId !== org._id) return { ok: false, reason: "no_contact" };
  if (isOffBusiness(contact.relation)) return { ok: false, reason: "not_a_client" };

  let sawGroup = false;
  const ofContact = async (c: Doc<"conversations"> | null): Promise<boolean> => {
    if (!c || c.organizationId !== org._id) return false;
    if (c.kind === "group") {
      sawGroup = true;
      return false;
    }
    const lead = await getLeadRef(ctx.db, c.leadId);
    return !!lead && lead.organizationId === org._id && lead.contactId === contact._id;
  };
  const candidates: Doc<"conversations">[] = [];
  if (args.conversationId) {
    const c = await ctx.db.get(args.conversationId);
    if (c && (await ofContact(c))) candidates.push(c);
  }
  // Mais recentes primeiro (o `take` crescente perderia a conversa nova de um contato antigo).
  const leads = (await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", contact._id)).order("desc").take(LEADS_SCAN)).filter(
    (l) => l.organizationId === org._id
  );
  const others: Doc<"conversations">[] = [];
  for (const lead of leads) {
    const convs = await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", lead._id)).order("desc").take(CONVERSATIONS_PER_LEAD);
    for (const c of convs) {
      if (c.organizationId !== org._id || candidates.some((x) => x._id === c._id)) continue;
      if (c.kind === "group") sawGroup = true;
      else others.push(c);
    }
  }
  others.sort((x, y) => Number(DISPATCHING_CHANNELS.has(y.channel)) - Number(DISPATCHING_CHANNELS.has(x.channel)) || recency(y) - recency(x));
  candidates.push(...others);
  if (candidates.length === 0) return { ok: false, reason: sawGroup ? "group_conversation" : "no_conversation" };

  let firstFailure: CustomerNoticeSkipReason | null = null;
  for (const conversation of candidates) {
    const r = await checkConversation(ctx, org, contact, conversation, now);
    if (r.ok) return r;
    firstFailure ??= r.reason;
  }
  return { ok: false, reason: firstFailure ?? "no_conversation" };
}

/** Uma conversa candidata: canal, conexão, janela, identidade e opt-out. */
async function checkConversation(
  ctx: ReadCtx,
  org: Doc<"organizations">,
  contact: Doc<"contacts">,
  conversation: Doc<"conversations">,
  now: number
): Promise<ChannelResolution> {
  if (!DISPATCHING_CHANNELS.has(conversation.channel)) return { ok: false, reason: "channel_unsupported" };
  const config = await resolveConversationChannelConfig(ctx, conversation);
  if (!config || config.status !== "active") return { ok: false, reason: "channel_disconnected" };
  let transport: ChannelTransport;
  try {
    transport = configTransport(config);
  } catch {
    return { ok: false, reason: "channel_unsupported" };
  }
  if (transport === "bridge" && isSessionLostState(config.bridgeSessionState)) return { ok: false, reason: "channel_disconnected" };
  if (transport === "instagram" || transport === "messenger") {
    if (!modulesOf(org).metaMessaging) return { ok: false, reason: "channel_disconnected" };
    if (config.metaConnectionId) {
      const conn = await ctx.db.get(config.metaConnectionId);
      if (!conn || conn.authState !== "ok") return { ok: false, reason: "channel_disconnected" };
    }
    const w = metaConversationWindow(transport, conversation, now);
    if (!w.open || w.closesAt === undefined || w.closesAt - META_AI_WINDOW_MARGIN_MS <= now) return { ok: false, reason: "outside_24h_window" };
    // Opt-out é por IDENTIDADE do config (sem telefone): sem identidade resolvível, falha fechado (regra do follow-up).
    const identities = await ctx.db.query("contactChannelIdentities").withIndex("by_contact", (q) => q.eq("contactId", contact._id)).take(50);
    const identity = identities.find((i) => i.channelConfigId === config._id && i.organizationId === org._id);
    if (!identity) return { ok: false, reason: "no_channel_identity" };
    if (identity.optedOutAt !== undefined) return { ok: false, reason: "opted_out" };
  } else {
    // WhatsApp: a API oficial só aceita texto livre dentro da janela (template NUNCA nesta rodada); o bridge não tem janela.
    if (transport === "meta" && (!conversation.lastInboundAt || conversation.lastInboundAt + SERVICE_WINDOW_MS - META_AI_WINDOW_MARGIN_MS <= now)) {
      return { ok: false, reason: "outside_24h_window" };
    }
    const phone = contact.whatsappNumber ?? contact.phone;
    if (phone && (await isOptedOutAnySpelling(ctx, org._id, phone))) return { ok: false, reason: "opted_out" };
    if (transport === "bridge" && isAutomatedSendBlocked(contact, phone)) return { ok: false, reason: "not_on_whatsapp" };
  }
  return { ok: true, conversation, channel: channelDisplayName(transport, conversation.channel), transport };
}

/**
 * Grupo: o titular (quem tem contato) e quantas pessoas do grupo ESTE ato afetou: no mesmo início, com status de `statuses`
 * e, no cancelamento, cancelados no relógio do ato (`cancelledAt === actAt`; acompanhante cancelado antes não conta).
 */
async function partyOf(
  ctx: ReadCtx,
  a: AppointmentDoc,
  statuses: readonly string[],
  actAt?: number
): Promise<{ titular: AppointmentDoc; size: number }> {
  if (!a.partyKey) return { titular: a, size: 1 };
  const { rows } = await readAppointmentsStartingBetween(ctx, a.organizationId, a.startTime, a.startTime + 1, PARTY_SCAN);
  const party = rows.filter(
    (r) => r.partyKey === a.partyKey && statuses.includes(r.status) && (actAt === undefined || r.status !== "cancelled" || r.cancelledAt === actAt)
  );
  const titular = party.find((r) => r.contactId !== undefined) ?? (a.contactId ? a : party[0] ?? a);
  return { titular, size: Math.max(1, party.length) };
}

const ACTIVE = ["scheduled", "confirmed", "pending_approval"] as const;
const statusesFor = (event: CustomerNoticeEvent): readonly string[] =>
  event === "cancelled" || event === "declined" ? ["cancelled"] : event === "approved" ? ["scheduled", "confirmed"] : ACTIVE;

export type CustomerNoticePlan = { willNotify: boolean; channel?: CustomerNoticeChannelLabel; reason?: CustomerNoticeSkipReason };

/** Ação da tela/Copiloto → evento do aviso (recusar = cancelar um pedido que aguardava aprovação). */
export function eventForAction(action: "reschedule" | "cancel" | "approve" | "decline", status: string): CustomerNoticeEvent {
  if (action === "reschedule") return "rescheduled";
  if (action === "approve") return "approved";
  if (action === "decline") return "declined";
  return status === "pending_approval" ? "declined" : "cancelled";
}

/**
 * "O cliente seria avisado?" ANTES do ato (tela e prévia do Copiloto), com as MESMAS regras do envio (menos a conferência
 * de estado, que só existe depois do ato). Só lê.
 */
export async function planCustomerNotice(
  ctx: ReadCtx,
  args: { appointment: AppointmentDoc; event: CustomerNoticeEvent; now: number }
): Promise<CustomerNoticePlan> {
  const a = args.appointment;
  const org = await ctx.db.get(a.organizationId);
  if (!org || !modulesOf(org).scheduling) return { willNotify: false, reason: "org_disabled" };
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", a.organizationId)).first();
  const cn = resolveCustomerNotices(settingsDoc?.customerNotices);
  if (!cn.enabled) return { willNotify: false, reason: "org_disabled" };
  if (!cn.events[args.event]) return { willNotify: false, reason: "event_disabled" };
  if (args.event !== "rescheduled" && a.startTime <= args.now) return { willNotify: false, reason: "past_appointment" };
  if (outboundBlockedFor(org, args.now)) return { willNotify: false, reason: "plan_readonly" };
  const { titular } = await partyOf(ctx, a, [a.status]);
  const ch = await resolveCustomerChannel(ctx, { org, contactId: titular.contactId, conversationId: titular.conversationId, now: args.now });
  return ch.ok ? { willNotify: true, channel: ch.channel } : { willNotify: false, reason: ch.reason };
}

/** O agendamento ainda está como o ato o deixou? (desfazer, nova remarcação ou mudança de horário antes do envio = não envia) */
function stillValid(row: Doc<"schedCustomerNotices">, a: AppointmentDoc, previous: AppointmentDoc | null): boolean {
  if (a.startTime !== row.startTime) return false;
  switch (row.event) {
    case "rescheduled":
      return (ACTIVE as readonly string[]).includes(a.status) && (!previous || previous.status === "rescheduled");
    case "approved":
      return a.status === "scheduled" || a.status === "confirmed";
    case "cancelled":
    case "declined":
      return a.status === "cancelled";
  }
}

const markSkipped = (ctx: MutationCtx, row: Doc<"schedCustomerNotices">, reason: CustomerNoticeSkipReason, now: number, conversationId?: Id<"conversations">) =>
  skipNoticeRow(ctx, row, reason, now, conversationId);

/** A linha ainda descreve o estado atual do agendamento (e do antigo, na remarcação direta)? */
async function rowStillValid(ctx: ReadCtx, row: Doc<"schedCustomerNotices">): Promise<boolean> {
  const a = await ctx.db.get(row.appointmentId);
  if (!a || a.organizationId !== row.organizationId) return false;
  const previousDoc = row.event === "rescheduled" && row.previousAppointmentId ? await ctx.db.get(row.previousAppointmentId) : null;
  const previous = previousDoc && previousDoc.organizationId === row.organizationId ? previousDoc : null;
  return stillValid(row, a, previous);
}

/**
 * Desfechos decididos NO ATO do aviso posterior (não na entrega): com o estado ainda como aquele ato deixou, o posterior
 * representa o cliente e o anterior se cala (horário de volta ao conhecido, "não avisar desta vez", já falado na conversa,
 * chave de API sem `notifyCustomer: true`, evento desligado).
 */
const DECIDED_AT_ACT: ReadonlySet<CustomerNoticeSkipReason> = new Set<CustomerNoticeSkipReason>([
  "reverted_to_known_time",
  "skipped_by_actor",
  "already_told_in_chat",
  "api_not_requested",
  "event_disabled",
]);
const SUPERSEDE_CHAIN_MAX = 10;

/**
 * Aviso anterior que um posterior herdou (`supersededBy`): algum elo da cadeia ainda cobre o cliente? Cobre quem já saiu ou
 * quem ainda vale contra o estado atual (pendente ou calado por decisão do ato). Se todos foram desfeitos, o anterior fala
 * (e se revalida sozinho). Devolve o motivo para calar o anterior, ou `null`.
 */
async function coveredByLaterNotice(
  ctx: MutationCtx,
  row: Doc<"schedCustomerNotices">
): Promise<"superseded" | "reverted_to_known_time" | null> {
  let nextId = row.supersededBy;
  for (let i = 0; nextId && i < SUPERSEDE_CHAIN_MAX; i++) {
    const next: Doc<"schedCustomerNotices"> | null = await ctx.db.get(nextId);
    if (!next || next.organizationId !== row.organizationId) return null;
    if (next.status === "sent") return "superseded";
    const live = next.status === "pending" || (next.reason !== undefined && DECIDED_AT_ACT.has(next.reason));
    if (live && (await rowStillValid(ctx, next))) return next.reason === "reverted_to_known_time" ? "reverted_to_known_time" : "superseded";
    nextId = next.supersededBy;
  }
  return null;
}

/**
 * Envio (a `internalMutation` agendada pelo ato chama isto). Idempotente: só a linha `pending` envia, e ela vira `sent` NA
 * MESMA transação do insert da mensagem (reexecução do scheduler ou OCC = no máximo uma mensagem). Reconfere TUDO agora:
 * módulo, interruptor geral e do evento, estado do agendamento, horário no passado, modo leitura, contato e canal.
 */
export async function deliverCustomerNoticeCore(
  ctx: MutationCtx,
  noticeId: Id<"schedCustomerNotices">,
  now: number
): Promise<"sent" | "skipped" | "noop"> {
  const row = await ctx.db.get(noticeId);
  if (!row || row.status !== "pending") return "noop";
  const skip = async (reason: CustomerNoticeSkipReason, conversationId?: Id<"conversations">) => {
    await markSkipped(ctx, row, reason, now, conversationId);
    return "skipped" as const;
  };
  const org = await ctx.db.get(row.organizationId);
  if (!org || !modulesOf(org).scheduling) return await skip("org_disabled");
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", row.organizationId)).first();
  const cn = resolveCustomerNotices(settingsDoc?.customerNotices);
  if (!cn.enabled) return await skip("org_disabled");
  if (!cn.events[row.event]) return await skip("event_disabled");
  // Herdado por um aviso posterior: cala-se se ele ainda cobre o cliente; se ele foi desfeito, este fala (revalidado abaixo).
  if (row.supersededBy) {
    const covered = await coveredByLaterNotice(ctx, row);
    if (covered) return await skip(covered);
  }

  const appointment = await ctx.db.get(row.appointmentId);
  if (!appointment || appointment.organizationId !== row.organizationId) return await skip("superseded");
  const previousDoc = row.previousAppointmentId ? await ctx.db.get(row.previousAppointmentId) : null;
  const previous = previousDoc && previousDoc.organizationId === row.organizationId ? previousDoc : null;
  // Remarcação direta: o antigo tem de ter virado `rescheduled`; proposta: o original é só referência do texto.
  if (!stillValid(row, appointment, row.event === "rescheduled" ? previous : null)) return await skip("superseded");
  if (row.startTime <= now) return await skip("past_appointment");
  if (outboundBlockedFor(org, now)) return await skip("plan_readonly");

  const { titular, size } = await partyOf(ctx, appointment, statusesFor(row.event), row.createdAt);
  const ch = await resolveCustomerChannel(ctx, { org, contactId: titular.contactId, conversationId: titular.conversationId, now });
  if (!ch.ok) return await skip(ch.reason);

  const tz = assertValidTimezone(org.settings.timezone);
  const previousStartTime = row.previousStartTime ?? previous?.startTime;
  const previousState: "scheduled" | "pending" | "gone" | undefined =
    row.event === "declined" && row.proposal
      ? previous && (previous.status === "scheduled" || previous.status === "confirmed")
        ? "scheduled"
        : previous && previous.status === "pending_approval"
          ? "pending"
          : "gone"
      : undefined;
  const content = buildCustomerNoticeText({
    event: row.event,
    serviceName: appointment.serviceName,
    // Cancelamento de uma remarcação que ainda não tinha saído: o texto cita o horário que o cliente CONHECE.
    startTime: row.knownStartTime ?? appointment.startTime,
    ...(previousStartTime !== undefined ? { previousStartTime } : {}),
    proposal: row.proposal === true,
    fromPending: row.fromPending === true,
    ...(previousState ? { previousState } : {}),
    partySize: size,
    now,
    tz,
  });

  const conversation = ch.conversation;
  const messageId = await ctx.db.insert(
    "messages",
    withMessageSearch({
      organizationId: conversation.organizationId,
      conversationId: conversation._id,
      leadId: conversation.leadId,
      direction: "outbound",
      senderType: "human",
      content,
      contentType: "text",
      isInternal: false,
      // `scheduled: true` = digitação humanizada no bridge (como agendadas e boas-vindas). `schedNotice` marca a mensagem
      // de SISTEMA da agenda (o inbox mostra "Aviso da agenda"; a interpretação do C1 a ignora).
      metadata: { schedNotice: { event: row.event, appointmentId: row.appointmentId, noticeId: row._id }, scheduled: true },
      createdAt: now,
    })
  );
  await ctx.db.patch(conversation._id, {
    lastMessageAt: now,
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    // Sem `firstResponsePatch`: aviso automático não é resposta da equipe. Se a última mensagem era do CLIENTE, a prévia e a
    // direção da lista não mudam (o aviso não pode fazer a conversa parecer respondida e esconder a pergunta dele).
    ...(conversation.lastMessageDirection === "inbound" ? {} : await lastMessagePatchForId(ctx, conversation, messageId)),
  });
  const what = CUSTOMER_NOTICE_EVENT_LABEL[row.event];
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead && lead.organizationId === conversation.organizationId) {
    await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now });
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: lead._id,
      type: "message_sent",
      actorType: "system",
      content: `Cliente avisado pelo ${ch.channel}: ${what} do horário ${appointmentLabel(appointment, tz)}`,
      metadata: { conversationId: conversation._id, appointmentId: row.appointmentId, schedNotice: true },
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
      automated: "agenda_notice",
    },
  });
  await scheduleOutboundDispatch(ctx, conversation, messageId, { org });
  await ctx.db.patch(row._id, { status: "sent", conversationId: conversation._id, messageId, channel: ch.channel, decidedAt: now });
  await recordCustomerNoticeAudit(ctx, {
    organizationId: row.organizationId,
    appointmentId: row.appointmentId,
    noticeId: row._id,
    event: row.event,
    sent: true,
    conversationId: conversation._id,
    channel: ch.channel,
    now,
  });
  return "sent";
}

/**
 * "Não avisar desta vez": marca `skipped` os avisos AINDA PENDENTES que ESTA transação enfileirou (ids guardados por
 * `enqueueAgendaCustomerMessage`, nunca uma busca por relógio). O envio agendado acha a linha não pendente e não faz nada.
 * Chamado DEPOIS do core, na mesma transação.
 */
export async function suppressCustomerNoticesOfAct(
  ctx: MutationCtx,
  args: { reason: "skipped_by_actor" | "already_told_in_chat" | "api_not_requested"; now: number }
): Promise<number> {
  let n = 0;
  for (const id of noticesCreatedInThisTransaction(ctx)) {
    const row = await ctx.db.get(id);
    if (!row || row.status !== "pending") continue;
    await markSkipped(ctx, row, args.reason, args.now);
    n++;
  }
  return n;
}

export type CustomerAlreadyNotified = { event: CustomerNoticeEvent; sentAt: number; conversationId?: Id<"conversations"> };

/**
 * O que o cliente ouviu por último (`event`) continua verdade no estado para onde o desfazer leva? `target` = status que o
 * desfazer restaura, ou `previous_time` quando o desfazer devolve a remarcação ao horário antigo.
 */
function noticeMatchesUndoTarget(event: CustomerNoticeEvent, target: string): boolean {
  switch (event) {
    case "cancelled":
    case "declined":
      return target === "cancelled";
    case "approved":
      return target === "scheduled" || target === "confirmed";
    case "rescheduled":
      // O cliente conhece o horário NOVO: só um desfazer que mantém o agendamento ativo nesse horário bate.
      return (ACTIVE as readonly string[]).includes(target);
  }
}

/**
 * Prévia do DESFAZER (tela e Copiloto): o cliente vai ficar com uma informação errada se o desfazer acontecer? O desfazer
 * nunca avisa sozinho; isto só deixa claro que é preciso combinar com o cliente pela conversa. Compara o ÚLTIMO aviso
 * enviado (do agendamento ou do grupo no mesmo horário) com o estado de destino do desfazer: o status anterior do último
 * registro de mudança de status (sem desfazeres) que levou à situação atual; sem registro (remarcação recém-feita,
 * desfeita por `undoBooking`), o horário antigo. Incompatível = `customerAlreadyNotified`, mesmo que o aviso seja de um ato
 * anterior (cancelar avisado, desfazer, cancelar de novo sem avisar: desfazer agora deixaria o cliente achando que está
 * cancelado). Só leitura.
 */
export async function customerAlreadyNotifiedFor(ctx: ReadCtx, a: AppointmentDoc): Promise<CustomerAlreadyNotified | null> {
  const logs = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "schedAppointment").eq("entityId", a._id))
    .order("desc")
    .take(UNDO_AUDIT_SCAN);
  const act = logs.find(
    (l) => l.organizationId === a.organizationId && l.metadata?.statusChange === true && l.metadata?.undo !== true && l.changes?.after?.status === a.status
  );
  const beforeStatus = act?.changes?.before?.status;
  const target = typeof beforeStatus === "string" ? beforeStatus : act ? null : "previous_time";
  if (target === null) return null;
  const own = await ctx.db.query("schedCustomerNotices").withIndex("by_appointment", (q) => q.eq("appointmentId", a._id)).order("desc").take(10);
  const partyKey = a.partyKey;
  const party = partyKey
    ? (
        await ctx.db
          .query("schedCustomerNotices")
          .withIndex("by_organization_and_group_key", (q) => q.eq("organizationId", a.organizationId).eq("groupKey", partyKey))
          .order("desc")
          .take(10)
      ).filter((r) => r.startTime === a.startTime)
    : [];
  const sent = [...own, ...party]
    .filter((r) => r.organizationId === a.organizationId && r.status === "sent")
    .sort((x, y) => (y.decidedAt ?? y.createdAt) - (x.decidedAt ?? x.createdAt))[0];
  if (!sent || noticeMatchesUndoTarget(sent.event, target)) return null;
  return { event: sent.event, sentAt: sent.decidedAt ?? sent.createdAt, ...(sent.conversationId ? { conversationId: sent.conversationId } : {}) };
}

/**
 * Escolha do aviso por ato (item 8): `notifyCustomer: false` = "Não avisar desta vez" (`skipped_by_actor`). Chave de API
 * (REST/MCP, `via` `rest`/`mcp`) NÃO avisa por padrão: integração que sincroniza agenda não pode disparar mensagens em
 * lote; só com `notifyCustomer: true` explícito (`api_not_requested` quando ausente). Chamada DEPOIS do core.
 */
export async function applyCustomerNoticeChoice(
  ctx: MutationCtx,
  args: { notifyCustomer: boolean | undefined; via: string | undefined; now: number }
): Promise<void> {
  if (args.notifyCustomer === false) await suppressCustomerNoticesOfAct(ctx, { reason: "skipped_by_actor", now: args.now });
  else if ((args.via === "rest" || args.via === "mcp") && args.notifyCustomer !== true) {
    await suppressCustomerNoticesOfAct(ctx, { reason: "api_not_requested", now: args.now });
  }
}
