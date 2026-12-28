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
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { type AppointmentDoc, isDepositOpen } from "./schedBookingOps";
import { resolveConversationChannelConfig } from "./channelResolve";
import { channelDisplayName, configTransport, type ChannelTransport } from "./channelTransport";
import { isSessionLostState } from "./channelHealthSignals";
import { isOffBusiness } from "./contactRelation";
import { lastMessagePatchForId } from "./conversationListFields";
import { getLeadRef } from "./leadRef";
import { leadContactPatch } from "./leadContact";
import { withMessageSearch } from "./messageSearch";
import { META_AI_WINDOW_MARGIN_MS, metaConversationWindow } from "./metaSend";
import { modulesOf } from "./orgModules";
import { scheduleOutboundDispatch } from "./outboundDispatch";
import { DISPATCHING_CHANNELS, outboundBlockedFor } from "./readOnly";
import { appointmentLabel } from "./schedBookingEffects";
import {
  AI_ACT_NOTICE_DELAY_MS,
  AI_ACT_NOTICE_MAX_WAIT_MS,
  buildCustomerNoticeText,
  CUSTOMER_NOTICE_EVENT_LABEL,
  customerMessagesDisabledByEnv,
  type CustomerNoticeChannelLabel,
  type CustomerNoticeEvent,
  type CustomerNoticeSkipReason,
  type NoticeState,
  noticeStatusOf,
  reconcileCustomerNotice,
  resolveCustomerNotices,
} from "./schedCustomerNotice";
import { isDeadQueueItem } from "./aiQueueZombies";
import { chainRootOf, chainRows, closedAt, lastToldExpired, noticesCreatedInThisTransaction, recordCustomerNoticeAudit, skipNoticeRow } from "./schedCustomerNoticeQueue";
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
  event === "cancelled" || event === "declined"
    ? ["cancelled"]
    : event === "approved"
      ? ["scheduled", "confirmed"]
      : event === "expired" || event === "deposit_reminder"
        ? ["pending_approval"]
        : ACTIVE;

/**
 * Pedido vencido sem resposta (`proposal_expired`): ainda `pending_approval`, ou RECUSADO pela equipe depois de vencer (a
 * mensagem continua verdade). O próprio cliente desistir (IA/link) antes da entrega = ele já sabe: `superseded`.
 */
const EXPIRED_CODE = "proposal_expired";
function isExpiredRequest(a: AppointmentDoc): boolean {
  if (a.needsAttention?.code !== EXPIRED_CODE) return false;
  return a.status === "pending_approval" || (a.status === "cancelled" && a.cancelledFromStatus === "pending_approval" && a.cancelledByClass === "staff");
}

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

/** Proposta (e linha antiga sem `chainKey`): o agendamento ainda está como o ato o deixou? */
function stillValid(row: Doc<"schedCustomerNotices">, a: AppointmentDoc, previous: AppointmentDoc | null, now: number): boolean {
  if (a.startTime !== row.startTime) return false;
  switch (row.event) {
    case "rescheduled":
      return (ACTIVE as readonly string[]).includes(a.status) && (!previous || previous.status === "rescheduled");
    case "approved":
      return a.status === "scheduled" || a.status === "confirmed";
    case "cancelled":
    case "declined":
      return a.status === "cancelled";
    case "expired":
      // Recusado logo depois de vencer (antes da entrega) continua verdade: "não foi confirmado a tempo e a vaga foi liberada".
      return isExpiredRequest(a);
    case "deposit_reminder":
      // Comprovante chegou, equipe decidiu ou o prazo acabou enquanto a mensagem esperava: nada a lembrar.
      return isDepositOpen(a) && a.deposit!.dueAt > now;
  }
}

const markSkipped = (ctx: MutationCtx, row: Doc<"schedCustomerNotices">, reason: CustomerNoticeSkipReason, now: number, conversationId?: Id<"conversations">) =>
  skipNoticeRow(ctx, row, reason, now, conversationId);

/**
 * Agendamento VIVO da cadeia (os agendamentos que os atos da janela tocaram): o ativo (no máximo um: remarcar marca o
 * antigo `rescheduled`, desfazer cancela o novo e restaura o antigo); sem ativo, o cancelado por último.
 */
async function liveOfChain(ctx: ReadCtx, row: Doc<"schedCustomerNotices">): Promise<AppointmentDoc | null> {
  const ids = row.chainIds ?? [row.appointmentId];
  const docs: AppointmentDoc[] = [];
  for (const id of ids) {
    const d = await ctx.db.get(id);
    if (d && d.organizationId === row.organizationId) docs.push(d);
  }
  const active = docs.filter((d) => (ACTIVE as readonly string[]).includes(d.status)).sort((x, y) => y._creationTime - x._creationTime)[0];
  if (active) return active;
  return docs.filter((d) => d.status === "cancelled").sort((x, y) => (y.cancelledAt ?? 0) - (x.cancelledAt ?? 0))[0] ?? null;
}

/** Mensagens da conversa lidas depois do ato da IA (a resposta daquela rodada é a primeira saída da IA depois dele). */
const AI_REPLY_SCAN = 30;

/**
 * A resposta da IA da rodada que remarcou/cancelou SAIU? `told` = há mensagem de saída da IA (não interna, não rascunho,
 * não aviso da agenda, sem falha de entrega registrada) gravada na conversa do ato depois dele; `wait` = ainda não, mas o
 * turno da IA da conversa segue na fila (`processing`, ou `pending` de nova tentativa) e o teto de espera não passou;
 * `not_told` = a resposta foi descartada (commit recusado: repasse, pausa, teto de respostas, lock perdido, humano
 * respondeu; erro sem nova tentativa; robô). Falha de entrega que o canal só registra DEPOIS desta conferência não é vista.
 */
async function aiReplyAfterAct(ctx: MutationCtx, conversationId: Id<"conversations">, at: number, now: number): Promise<"told" | "wait" | "not_told"> {
  const after = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).gte("createdAt", at))
    .take(AI_REPLY_SCAN);
  const replied = after.some(
    (m) =>
      m.direction === "outbound" &&
      m.senderType === "ai" &&
      !m.isInternal &&
      m.deliveryStatus !== "failed" &&
      m.metadata?.aiDraft === undefined &&
      m.metadata?.schedNotice === undefined
  );
  if (replied) return "told";
  if (now >= at + AI_ACT_NOTICE_MAX_WAIT_MS) return "not_told";
  for (const status of ["processing", "pending"] as const) {
    const busy = await ctx.db
      .query("aiReplyQueue")
      .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", status))
      .first();
    // Item morto (zumbi) não segura o aviso: `lib/aiQueueZombies.ts`.
    if (busy && !isDeadQueueItem(busy, now)) return "wait";
  }
  return "not_told";
}

/** O que dizer (ou o motivo de não dizer), decidido na entrega. */
type DeliveryPlan =
  | {
      ok: true;
      event: CustomerNoticeEvent;
      appointment: AppointmentDoc;
      textStartTime: number;
      previousStartTime?: number;
      proposal: boolean;
      fromPending: boolean;
      previousState?: "scheduled" | "pending" | "gone";
      /** Grupo: no cancelamento, conta só quem foi cancelado no mesmo instante. */
      partyActAt?: number;
      told?: NoticeState;
    }
  /** `told`: o que o cliente passa a conhecer se a linha fechar por escolha do ato (avisou por outro meio). */
  | { ok: false; reason: CustomerNoticeSkipReason; event?: CustomerNoticeEvent; appointmentId?: AppointmentDoc["_id"]; told?: NoticeState };

/** Proposta e linha antiga: conferência do ato (o estado ainda é o que o ato deixou?). */
async function planByAct(ctx: MutationCtx, row: Doc<"schedCustomerNotices">, now: number): Promise<DeliveryPlan> {
  const appointment = await ctx.db.get(row.appointmentId);
  if (!appointment || appointment.organizationId !== row.organizationId) return { ok: false, reason: "superseded" };
  const previousDoc = row.previousAppointmentId ? await ctx.db.get(row.previousAppointmentId) : null;
  const previous = previousDoc && previousDoc.organizationId === row.organizationId ? previousDoc : null;
  // Remarcação direta: o antigo tem de ter virado `rescheduled`; proposta: o original é só referência do texto.
  if (!stillValid(row, appointment, row.event === "rescheduled" ? previous : null, now)) return { ok: false, reason: "superseded" };
  const previousStartTime = row.previousStartTime ?? previous?.startTime;
  const previousState: "scheduled" | "pending" | "gone" | undefined =
    (row.event === "declined" || row.event === "expired") && row.proposal
      ? previous && (previous.status === "scheduled" || previous.status === "confirmed")
        ? "scheduled"
        : previous && previous.status === "pending_approval"
          ? "pending"
          : "gone"
      : undefined;
  let told: NoticeState | undefined;
  if (row.event === "expired") {
    // O que a mensagem do vencimento diria o cliente JÁ SABE? Vale o mais novo entre a última linha fechada da cadeia deste
    // pedido (ou da proposta) e o último aviso de vencimento deste agendamento (linha avulsa: vencer, recusar, desfazer e
    // vencer de novo). Então nada sai.
    const says = expiredNoticeSays(row, appointment, previous);
    told = says;
    const rows = await chainRows(ctx, row.organizationId, (await chainRootOf(ctx, appointment)) as string);
    const last = rows.find(
      (r) => r._id !== row._id && r.status !== "pending" && r.knownResetAt === undefined && (row.proposal ? r.proposal === true && r.appointmentId === row.appointmentId : !r.proposal)
    );
    // O que essa linha deixou o cliente sabendo: o que ela disse (`told`) ou, se fechou sem dizer, o que ele já conhecia.
    const fromChain: NoticeState | null = last?.toldStatus && last.toldStartTime !== undefined
      ? { status: last.toldStatus, startTime: last.toldStartTime }
      : last?.knownStatus && last.knownStartTime !== undefined
        ? { status: last.knownStatus, startTime: last.knownStartTime }
        : null;
    const fromExpired = await lastToldExpired(ctx, row.organizationId, row.appointmentId, row._id);
    const knows = fromExpired && (!last || !fromChain || fromExpired.at > closedAt(last)) ? fromExpired.told : fromChain;
    if (knows && ((says.status === "cancelled" && knows.status === "cancelled") || (says.status === knows.status && says.startTime === knows.startTime))) {
      return { ok: false, reason: "reverted_to_known_time" };
    }
    // Pedido comum que o cliente NÃO conhece como pedido (a última notícia dele é outro estado: remarcação avisada e
    // desfeita, com a prévia do desfazer alertando a equipe): "seu pedido para <hora> não foi confirmado" citaria um
    // pedido que ele não sabe que existe. Nada sai.
    if (!row.proposal && knows && knows.status !== "pending") return { ok: false, reason: "superseded" };
    // A recusa do vencido pediu "não avisar" e segue valendo: o cliente soube por outro meio (o `told` fica gravado).
    if (row.choice && row.choice !== "notify") return { ok: false, reason: row.choice, event: "expired", told: says };
  }
  return {
    ok: true,
    event: row.event,
    appointment,
    textStartTime: row.knownStartTime ?? appointment.startTime,
    ...(previousStartTime !== undefined ? { previousStartTime } : {}),
    proposal: row.proposal === true,
    fromPending: row.fromPending === true,
    ...(previousState ? { previousState } : {}),
    partyActAt: row.createdAt,
    // Só o aviso do vencimento grava o que disse (a cadeia e `lastToldExpired` leem daqui); as linhas antigas, como antes.
    ...(told ? { told } : {}),
  };
}

/**
 * O que o aviso do pedido vencido diz ao cliente: proposta de remarcação com o original ainda marcado = "o horário de T0
 * continua marcado"; senão = o pedido não vale (cancelado, citando o horário pedido).
 */
function expiredNoticeSays(row: Doc<"schedCustomerNotices">, appointment: AppointmentDoc, previous: AppointmentDoc | null): NoticeState {
  const originalActive = previous && (previous.status === "scheduled" || previous.status === "confirmed");
  return row.proposal && originalActive ? { status: "booked", startTime: previous.startTime } : { status: "cancelled", startTime: appointment.startTime };
}

/**
 * Proposta (pedido de remarcação) com carimbo: reconcilia o pedido com o estado ATUAL da proposta. O cliente conhece "pedi
 * para remarcar de T0 para T1 e aguardo". Proposta marcada = remarcação aprovada; cancelada = recusa (o texto diz como ficou
 * o horário original agora); de volta a pendente (desfazer a recusa) = nada.
 */
async function planByProposal(ctx: MutationCtx, row: Doc<"schedCustomerNotices">, expiredNotices: boolean): Promise<DeliveryPlan> {
  const proposal = await ctx.db.get(row.appointmentId);
  if (!proposal || proposal.organizationId !== row.organizationId) return { ok: false, reason: "superseded" };
  // A proposta VENCEU pelo prazo e a org avisa o vencimento: quem fala com o cliente é o aviso do vencimento (linha avulsa);
  // a recusa posterior de um vencido não avisa de novo. Sem o caso ligado, a linha segue como antes.
  if (expiredNotices && proposal.needsAttention?.code === EXPIRED_CODE) return { ok: false, reason: "superseded" };
  const st = noticeStatusOf(proposal.status);
  if (st === "pending") return { ok: false, reason: "reverted_to_known_time" };
  if (st === null) return { ok: false, reason: "superseded" };
  const previousDoc = row.previousAppointmentId ? await ctx.db.get(row.previousAppointmentId) : null;
  const previous = previousDoc && previousDoc.organizationId === row.organizationId ? previousDoc : null;
  const previousStatus = previous ? noticeStatusOf(previous.status) : null;
  // Aprovada e logo cancelada (antes do envio): o cliente só conhecia o horário original marcado → cancelamento dele.
  const approvedThenCancelled = st === "cancelled" && previous?.status === "rescheduled" && previous.rescheduledToId === proposal._id;
  // Como fica para o cliente: proposta marcada; recusada com o original ativo/pedido; ou nada marcado.
  const told: NoticeState =
    st === "booked"
      ? { status: "booked", startTime: proposal.startTime }
      : previous && (previousStatus === "booked" || previousStatus === "pending")
        ? { status: previousStatus, startTime: previous.startTime }
        : { status: "cancelled", startTime: approvedThenCancelled ? previous!.startTime : proposal.startTime };
  // A proposta já tinha dito algo ao cliente (linha anterior fechada; desfazer depois): igual ao que ele sabe = nada.
  if (row.knownStatus && row.knownStartTime !== undefined) {
    const sameAsKnown = (told.status === "cancelled" && row.knownStatus === "cancelled") || (told.status === row.knownStatus && told.startTime === row.knownStartTime);
    if (sameAsKnown) return { ok: false, reason: "reverted_to_known_time" };
  }
  const choice = row.choice ?? "notify";
  if (approvedThenCancelled) {
    if (choice !== "notify") return { ok: false, reason: choice, event: "cancelled", told };
    return {
      ok: true,
      event: "cancelled",
      appointment: proposal,
      textStartTime: previous!.startTime,
      proposal: false,
      fromPending: false,
      ...(proposal.cancelledAt !== undefined ? { partyActAt: proposal.cancelledAt } : {}),
      told,
    };
  }
  const event: CustomerNoticeEvent = st === "booked" ? "approved" : "declined";
  if (choice !== "notify") return { ok: false, reason: choice, event, told };
  const previousStartTime = row.previousStartTime ?? previous?.startTime;
  const previousState: "scheduled" | "pending" | "gone" | undefined =
    event === "declined" ? (previousStatus === "booked" ? "scheduled" : previousStatus === "pending" ? "pending" : "gone") : undefined;
  return {
    ok: true,
    event,
    appointment: proposal,
    textStartTime: proposal.startTime,
    ...(previousStartTime !== undefined ? { previousStartTime } : {}),
    proposal: true,
    fromPending: false,
    ...(previousState ? { previousState } : {}),
    ...(event === "declined" && proposal.cancelledAt !== undefined ? { partyActAt: proposal.cancelledAt } : {}),
    told,
  };
}

/** Linha da cadeia: reconcilia o que o cliente conhece com o estado atual do agendamento vivo. */
async function planByReconciliation(ctx: MutationCtx, row: Doc<"schedCustomerNotices">): Promise<DeliveryPlan> {
  const live = await liveOfChain(ctx, row);
  const current = live ? noticeStatusOf(live.status) : null;
  if (!live || !current || !row.knownStatus || row.knownStartTime === undefined) return { ok: false, reason: "superseded" };
  // Pedido VENCIDO e depois recusado pela equipe: a recusa não avisa (quem fala é o aviso do vencimento, se ligado). Sem
  // isso, uma linha da cadeia que sobrou na janela (remarcar e desfazer antes de vencer) reconciliava e mandava "Não foi
  // possível confirmar" junto com o aviso do vencimento.
  if (live.status === "cancelled" && live.needsAttention?.code === EXPIRED_CODE) return { ok: false, reason: "superseded", appointmentId: live._id };
  const known: NoticeState = { status: row.knownStatus, startTime: row.knownStartTime };
  const r = reconcileCustomerNotice(known, { status: current, startTime: live.startTime });
  const told: NoticeState = { status: current, startTime: live.startTime };
  const choice = row.choice ?? "notify";
  if (!r) {
    // Nada a dizer. Se o último ato em vigor foi "não avisar"/chat/API, o cliente soube do estado atual por outro meio
    // (inclusive cancelado → ativo no mesmo horário, que não tem texto): fica registrado como o conhecido.
    return choice !== "notify"
      ? { ok: false, reason: choice, appointmentId: live._id, told }
      : { ok: false, reason: "reverted_to_known_time", appointmentId: live._id };
  }
  if (choice !== "notify") {
    return { ok: false, reason: choice, event: r.event, appointmentId: live._id, told };
  }
  return {
    ok: true,
    event: r.event,
    appointment: live,
    textStartTime: r.startTime,
    ...(r.previousStartTime !== undefined ? { previousStartTime: r.previousStartTime } : {}),
    proposal: false,
    fromPending: r.fromPending,
    ...(live.status === "cancelled" && live.cancelledAt !== undefined ? { partyActAt: live.cancelledAt } : {}),
    told,
  };
}

/**
 * Envio (a `internalMutation` agendada pelo ato chama isto). Idempotente: só a linha `pending` com o carimbo (`version`)
 * da ÚLTIMA entrega agendada age (entrega antiga = no-op), e ela vira `sent` NA MESMA transação do insert da mensagem
 * (reexecução do scheduler ou OCC = no máximo uma mensagem). Decide AGORA o que dizer (reconciliação; proposta: conferência
 * do ato) e reconfere módulo, interruptores, horário no passado, modo leitura, contato e canal.
 */
export async function deliverCustomerNoticeCore(
  ctx: MutationCtx,
  noticeId: Id<"schedCustomerNotices">,
  now: number,
  version?: number
): Promise<"sent" | "skipped" | "noop"> {
  const first = await ctx.db.get(noticeId);
  if (!first || first.status !== "pending") return "noop";
  if (first.version !== undefined && version !== first.version) return "noop";
  let row = first;
  const skip = async (reason: CustomerNoticeSkipReason, conversationId?: Id<"conversations">) => {
    await markSkipped(ctx, row, reason, now, conversationId);
    return "skipped" as const;
  };
  const org = await ctx.db.get(row.organizationId);
  if (!org || !modulesOf(org).scheduling) return await skip("org_disabled");
  const settingsDoc = await ctx.db.query("schedSettings").withIndex("by_organization", (q) => q.eq("organizationId", row.organizationId)).first();
  const cn = resolveCustomerNotices(settingsDoc?.customerNotices);
  if (!cn.enabled) return await skip("org_disabled");

  const reconcile = row.chainKey !== undefined && !row.proposal;
  const byProposal = row.proposal === true && row.version !== undefined;

  // Ato da IA a pedido do cliente: ele só sabe do estado se a resposta da IA daquela rodada saiu.
  if (row.aiAct) {
    const ai = row.aiAct;
    const heard = await aiReplyAfterAct(ctx, ai.conversationId, ai.at, now);
    if (heard === "wait") {
      // A rodada da IA (ou a nova tentativa dela) ainda está na fila: adia, até o teto `AI_ACT_NOTICE_MAX_WAIT_MS`.
      await ctx.scheduler.runAfter(AI_ACT_NOTICE_DELAY_MS, internal.schedulingCustomerNotices.internalDeliver, {
        noticeId: row._id,
        ...(row.version !== undefined ? { version: row.version } : {}),
      });
      return "noop";
    }
    if (heard === "told") {
      if ((row.lastActAt ?? row.createdAt) <= ai.at) {
        // Nada mudou depois do ato da IA: o cliente sabe como ficou (o mesmo desfecho de antes do #227 para ato do cliente).
        await ctx.db.patch(row._id, row.proposal ? { knownResetAt: now } : { toldStatus: ai.status, toldStartTime: ai.startTime });
        row = (await ctx.db.get(row._id))!;
        return await skip("customer_changed");
      }
      // A equipe agiu depois, na mesma janela: o que o cliente conhece passa a ser o estado que a IA disse.
      if (reconcile) {
        await ctx.db.patch(row._id, { knownStatus: ai.status, knownStartTime: ai.startTime });
        row = (await ctx.db.get(row._id))!;
      }
    }
    // "not_told": a resposta da IA não saiu (descartada no commit, erro, robô): segue como ato da equipe que avisa.
  }
  const plan = reconcile ? await planByReconciliation(ctx, row) : byProposal ? await planByProposal(ctx, row, cn.events.expired) : await planByAct(ctx, row, now);
  // A linha passa a apontar para o agendamento vivo e o evento decidido (painel, auditoria, prévia do desfazer).
  const target = plan.ok ? { appointmentId: plan.appointment._id, event: plan.event } : { ...(plan.appointmentId ? { appointmentId: plan.appointmentId } : {}), ...(plan.event ? { event: plan.event } : {}) };
  if ((reconcile || byProposal) && (target.appointmentId !== undefined || target.event !== undefined)) {
    await ctx.db.patch(row._id, target);
    row = (await ctx.db.get(row._id))!;
  }
  if (!plan.ok) {
    // O último ato em vigor não pediu aviso ("já dito no chat", "não avisar desta vez" = você avisa por outro meio, API sem
    // opt-in = a integração já falou com o cliente): o cliente passou a conhecer o estado atual (a próxima linha herda daqui).
    if ((plan.reason === "already_told_in_chat" || plan.reason === "skipped_by_actor" || plan.reason === "api_not_requested") && plan.told) {
      await ctx.db.patch(row._id, { toldStatus: plan.told.status, toldStartTime: plan.told.startTime });
      row = (await ctx.db.get(row._id))!;
    }
    return await skip(plan.reason);
  }
  if (!cn.events[plan.event]) return await skip("event_disabled");
  const appointment = plan.appointment;
  if (appointment.startTime <= now) return await skip("past_appointment");
  if (outboundBlockedFor(org, now)) return await skip("plan_readonly");

  const { titular, size } = await partyOf(ctx, appointment, statusesFor(plan.event), plan.partyActAt);
  const ch = await resolveCustomerChannel(ctx, { org, contactId: titular.contactId, conversationId: titular.conversationId, now });
  if (!ch.ok) return await skip(ch.reason);

  // Interruptor único de emergência (env): na PORTA de envio, depois de toda a decisão. A linha fecha `globally_disabled`
  // sem gravar `told` (o cliente não soube); o agendamento já mudou normalmente.
  if (customerMessagesDisabledByEnv()) return await skip("globally_disabled", ch.conversation._id);

  const tz = assertValidTimezone(org.settings.timezone);
  const content = buildCustomerNoticeText({
    event: plan.event,
    serviceName: appointment.serviceName,
    // Cancelamento/recusa: o texto cita o horário que o cliente CONHECE.
    startTime: plan.textStartTime,
    ...(plan.previousStartTime !== undefined ? { previousStartTime: plan.previousStartTime } : {}),
    proposal: plan.proposal,
    fromPending: plan.fromPending,
    ...(plan.previousState ? { previousState: plan.previousState } : {}),
    partySize: size,
    ...(appointment.deposit ? { deposit: { dueAt: appointment.deposit.dueAt, expired: appointment.deposit.expiredAt !== undefined } } : {}),
    now,
    tz,
  });

  const conversation = ch.conversation;
  // leadContact: automated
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
      metadata: { schedNotice: { event: plan.event, appointmentId: appointment._id, noticeId: row._id }, scheduled: true },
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
  const what = CUSTOMER_NOTICE_EVENT_LABEL[plan.event];
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (lead && lead.organizationId === conversation.organizationId) {
    // Carimbo de contato (lib/leadContact): mensagem da agenda é automática, nunca contato da equipe.
    await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now, ...leadContactPatch(lead, { by: "automated", at: now }) });
    await ctx.db.insert("activities", {
      organizationId: conversation.organizationId,
      leadId: lead._id,
      type: "message_sent",
      actorType: "system",
      content: `Cliente avisado pelo ${ch.channel}: ${what} do horário ${appointmentLabel(appointment, tz)}`,
      metadata: { conversationId: conversation._id, appointmentId: appointment._id, schedNotice: true },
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
  await ctx.db.patch(row._id, {
    status: "sent",
    conversationId: conversation._id,
    messageId,
    channel: ch.channel,
    decidedAt: now,
    startTime: appointment.startTime,
    ...(plan.previousStartTime !== undefined ? { previousStartTime: plan.previousStartTime } : {}),
    ...(plan.told ? { toldStatus: plan.told.status, toldStartTime: plan.told.startTime } : {}),
  });
  await recordCustomerNoticeAudit(ctx, {
    organizationId: row.organizationId,
    appointmentId: appointment._id,
    noticeId: row._id,
    event: plan.event,
    sent: true,
    conversationId: conversation._id,
    channel: ch.channel,
    now,
  });
  return "sent";
}

/**
 * Escolha do ato na linha que ESTA transação enfileirou ou atualizou (ids guardados por `enqueueAgendaCustomerMessage`,
 * nunca uma busca por relógio): "Não avisar desta vez", "já dito no chat" ou API sem opt-in. Linha da cadeia: grava a
 * escolha do ÚLTIMO ato (a entrega decide; um ato posterior avisado volta a `notify` e fala a partir do que o cliente
 * conhece; a proposta, idem, na linha dela). Linha antiga sem carimbo: `skipped` na hora. Chamado DEPOIS do core, na
 * mesma transação.
 */
export async function suppressCustomerNoticesOfAct(
  ctx: MutationCtx,
  args: { reason: "skipped_by_actor" | "already_told_in_chat" | "api_not_requested"; now: number }
): Promise<number> {
  let n = 0;
  for (const id of noticesCreatedInThisTransaction(ctx)) {
    const row = await ctx.db.get(id);
    if (!row || row.status !== "pending") continue;
    // Aviso do vencimento "adotado" pela recusa "não avisar": como a cadeia, a escolha é decidida NA ENTREGA (o desfazer da
    // recusa na mesma janela a devolve a `notify`, `restoreExpiredNoticeChoice`); fechar já gravaria um "soube por outro
    // meio" que o desfazer tira da história.
    if (row.version !== undefined || row.event === "expired") await ctx.db.patch(row._id, { choice: args.reason });
    else await markSkipped(ctx, row, args.reason, args.now);
    n++;
  }
  return n;
}

export type NoticeDelivery = "sent" | "failed" | "pending";

/**
 * Estado REAL de entrega da mensagem de uma linha `sent` (aviso ou lembrete): lido da mensagem pelo id já guardado, sem job
 * nem escrita. `failed` = o canal recusou depois do insert (o `status: "sent"` da linha só diz que a mensagem foi gravada);
 * `pending` = ainda sem confirmação do canal; `sent` = enviada/entregue/lida. `undefined` = linha não enviada, sem mensagem,
 * mensagem apagada ou de outra org (não se afirma nada).
 */
export async function noticeDeliveryOf(
  ctx: ReadCtx,
  row: { organizationId: Id<"organizations">; status: string; messageId?: Id<"messages"> }
): Promise<NoticeDelivery | undefined> {
  if (row.status !== "sent" || !row.messageId) return undefined;
  const m = await ctx.db.get(row.messageId);
  if (!m || m.organizationId !== row.organizationId) return undefined;
  if (m.deliveryStatus === "failed") return "failed";
  return m.deliveryStatus === undefined ? "pending" : "sent";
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
    case "expired":
      // O cliente ouviu "não foi confirmado a tempo e a vaga foi liberada": só continua verdade se o pedido segue fora.
      return target === "cancelled";
    case "deposit_reminder":
      // Só lembra do comprovante: não afirma situação nenhuma.
      return true;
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
  const candidates = [...own, ...party]
    .filter((r) => r.organizationId === a.organizationId && r.status === "sent")
    .sort((x, y) => (y.decidedAt ?? y.createdAt) - (x.decidedAt ?? x.createdAt));
  // Entrega FALHADA (o canal recusou a mensagem depois do insert) = o cliente NÃO ouviu esse aviso: vale o enviado antes dele.
  let sent: Doc<"schedCustomerNotices"> | undefined;
  for (const r of candidates) {
    if ((await noticeDeliveryOf(ctx, r)) === "failed") continue;
    sent = r;
    break;
  }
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
