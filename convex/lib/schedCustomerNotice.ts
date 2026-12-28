/**
 * Agenda v2 — mensagem da AGENDA ao CLIENTE (item 8 da rodada de melhorias; lacunas C3/C4 do relatório 11). PURO (sem ctx):
 * eventos, motivos de não envio (lista fechada), classificação do ato da equipe e o TEXTO montado pelo servidor.
 *
 * Quem usa: `lib/schedCustomerNoticeQueue.ts` (gancho nos efeitos do ato), `lib/schedCustomerNoticeOps.ts` (canal apto,
 * envio idempotente, registro) e o front (rótulos dos motivos, pré-visualização do texto).
 *
 * Texto: fixo do sistema nesta rodada. Ponto de extensão para texto editável por org: `CustomerNoticeTemplates` (o
 * `buildCustomerNoticeText` recebe o conjunto; hoje só existe `DEFAULT_CUSTOMER_NOTICE_TEMPLATES`). O texto NUNCA leva nome
 * de profissional/sala, motivo interno da decisão, `cancelReason` digitado pela equipe nem preço: só serviço, dia da semana,
 * data e hora no fuso da org (o MESMO formatador das falas da IA, `formatSlotText`).
 */
import { v } from "convex/values";
import { formatSlotText, formatTimeLabel } from "./schedAttendantTools";
import { minutesOfDay } from "./schedTime";

// ---------------------------------------------------------------------------
// Eventos e motivos
// ---------------------------------------------------------------------------

/**
 * Eventos que a equipe causa e que avisam o cliente. Lembrete (F1) e outros entram aqui de forma ADITIVA (schema, texto,
 * conferência de estado em `stillValidFor` e interruptor), pela mesma entrada `enqueueAgendaCustomerMessage`.
 */
export const CUSTOMER_NOTICE_EVENTS = ["rescheduled", "cancelled", "approved", "declined", "expired", "deposit_reminder"] as const;
export type CustomerNoticeEvent = (typeof CUSTOMER_NOTICE_EVENTS)[number];
/**
 * `expired` (acertos): o pedido `pending_approval` venceu PELO PRAZO (`approval.holdHours`, ator `system`/`job`) e a vaga foi
 * liberada. Único evento que não é ato da equipe; desligado por padrão mesmo com o aviso ligado (`customerNotices.expired`).
 */
export const customerNoticeEventValidator = v.union(
  v.literal("rescheduled"),
  v.literal("cancelled"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("expired"),
  v.literal("deposit_reminder"),
);

/** Por que a mensagem NÃO saiu (código curto; nunca texto). Lista fechada: novo motivo = schema + rótulo + teste. */
export const CUSTOMER_NOTICE_SKIP_REASONS = [
  "org_disabled",
  "event_disabled",
  "skipped_by_actor",
  "already_told_in_chat",
  "no_contact",
  "not_a_client",
  "no_conversation",
  "group_conversation",
  "channel_unsupported",
  "channel_disconnected",
  "outside_24h_window",
  "opted_out",
  "not_on_whatsapp",
  "plan_readonly",
  "past_appointment",
  "superseded",
  "reverted_to_known_time",
  "no_channel_identity",
  "api_not_requested",
  "error",
  "customer_changed",
  "globally_disabled",
] as const;
export type CustomerNoticeSkipReason = (typeof CUSTOMER_NOTICE_SKIP_REASONS)[number];
export const customerNoticeSkipReasonValidator = v.union(
  v.literal("org_disabled"),
  v.literal("event_disabled"),
  v.literal("skipped_by_actor"),
  v.literal("already_told_in_chat"),
  v.literal("no_contact"),
  v.literal("not_a_client"),
  v.literal("no_conversation"),
  v.literal("group_conversation"),
  v.literal("channel_unsupported"),
  v.literal("channel_disconnected"),
  v.literal("outside_24h_window"),
  v.literal("opted_out"),
  v.literal("not_on_whatsapp"),
  v.literal("plan_readonly"),
  v.literal("past_appointment"),
  v.literal("superseded"),
  v.literal("reverted_to_known_time"),
  v.literal("no_channel_identity"),
  v.literal("api_not_requested"),
  v.literal("error"),
  v.literal("customer_changed"),
  v.literal("globally_disabled"),
);

/** Estado REAL de entrega da mensagem de uma linha `sent` (lido da mensagem): `failed` = o canal recusou ("não entregue"). */
export const deliveryValidator = v.union(v.literal("sent"), v.literal("failed"), v.literal("pending"));

/** Rótulo PT-BR para a tela ("O cliente não será avisado: <rótulo>") e para a auditoria. */
export const CUSTOMER_NOTICE_REASON_LABEL: Record<CustomerNoticeSkipReason, string> = {
  org_disabled: "os avisos ao cliente estão desligados nas configurações da Agenda",
  event_disabled: "o aviso deste tipo de mudança está desligado nas configurações da Agenda",
  skipped_by_actor: "foi escolhido não avisar desta vez",
  already_told_in_chat: "a equipe já combinou com o cliente na conversa",
  no_contact: "o agendamento não tem contato",
  not_a_client: "o contato está marcado como não cliente",
  no_conversation: "não há conversa com o contato",
  group_conversation: "a conversa do agendamento é um grupo",
  channel_unsupported: "o canal da conversa não envia mensagens",
  channel_disconnected: "o canal da conversa está desconectado",
  outside_24h_window: "a janela de 24 horas da conversa está fechada",
  opted_out: "o contato pediu para não receber mensagens",
  not_on_whatsapp: "o número do contato não está no WhatsApp",
  plan_readonly: "a conta está em modo leitura",
  past_appointment: "o horário já passou",
  superseded: "o agendamento mudou de novo antes do envio",
  reverted_to_known_time: "o horário voltou ao que o cliente já conhecia antes do envio",
  no_channel_identity: "o contato não tem identificação neste canal do Instagram/Messenger",
  api_not_requested: "a integração (API/MCP) não pediu para avisar o cliente",
  error: "ocorreu um erro ao preparar o aviso",
  customer_changed: "o próprio cliente mudou o horário antes do envio (ele já sabe como ficou)",
  globally_disabled: "as mensagens automáticas da agenda estão suspensas temporariamente",
};

/**
 * Interruptor ÚNICO de emergência (env do deployment, nunca por org): `AGENDA_CUSTOMER_MESSAGES_DISABLED=true` (ou `1`) corta
 * TODA mensagem automática da agenda ao cliente (aviso de mudança, pedido vencido, lembrete, "Presença confirmada") na porta
 * de envio, com o motivo `globally_disabled` na linha; o agendamento muda normalmente. `AGENDA_REMINDERS_DISABLED` continua
 * valendo só para o lembrete (e a confirmação de presença).
 */
export function customerMessagesDisabledByEnv(): boolean {
  const v = process.env.AGENDA_CUSTOMER_MESSAGES_DISABLED;
  return v === "true" || v === "1";
}

/**
 * Motivos que expõem algo do CONTATO (tipo, opt-out, número): quem só vê a própria agenda recebe um "não avisado"
 * genérico (`listForAppointment`).
 */
export const CUSTOMER_NOTICE_CONTACT_DETAIL_REASONS: ReadonlySet<CustomerNoticeSkipReason> = new Set([
  "not_a_client",
  "opted_out",
  "not_on_whatsapp",
  "no_channel_identity",
]);

export const CUSTOMER_NOTICE_EVENT_LABEL: Record<CustomerNoticeEvent, string> = {
  rescheduled: "remarcação",
  cancelled: "cancelamento",
  approved: "aprovação do pedido",
  declined: "recusa do pedido",
  expired: "pedido vencido sem resposta",
  deposit_reminder: "lembrete do comprovante do sinal",
};

/** Espera entre o ato e o envio: o "Desfazer" do aviso da tela dentro dela cancela o aviso (`superseded`). */
export const CUSTOMER_NOTICE_DELAY_MS = 10_000;

// ---------------------------------------------------------------------------
// Interruptor por org (resolvido em `resolveSchedSettings`)
// ---------------------------------------------------------------------------

export type CustomerNoticeEvents = Record<CustomerNoticeEvent, boolean>;
export type ResolvedCustomerNotices = {
  /** Liga SÓ com o aceite (`ack`) gravado por alguém com `agenda: manage` na tela; desligar depois mantém o aceite. */
  enabled: boolean;
  ack: { by: string; at: number } | undefined;
  /** Pré-marcados (ausente = ligado) para quando a org ligar o geral; `expired` é o único DESLIGADO quando ausente. */
  events: CustomerNoticeEvents;
};

export function resolveCustomerNotices(
  doc:
    | {
        enabled?: boolean;
        ack?: { by: string; at: number };
        rescheduled?: boolean;
        cancelled?: boolean;
        approved?: boolean;
        declined?: boolean;
        expired?: boolean;
      }
    | undefined,
): ResolvedCustomerNotices {
  return {
    enabled: doc?.ack !== undefined && doc.enabled !== false,
    ack: doc?.ack,
    events: {
      rescheduled: doc?.rescheduled ?? true,
      cancelled: doc?.cancelled ?? true,
      approved: doc?.approved ?? true,
      declined: doc?.declined ?? true,
      // Pedido que venceu sem resposta: caso OPCIONAL, desligado por padrão mesmo em org com o aviso ligado.
      expired: doc?.expired === true,
      // Lembrete do sinal: quem o liga é `deposit.remindMin`; aqui só o aceite geral dos avisos.
      deposit_reminder: true,
    },
  };
}

// ---------------------------------------------------------------------------
// Classificação do ato (o que a auditoria do ato diz → qual aviso, se algum)
// ---------------------------------------------------------------------------

export type ActClassification = {
  event: CustomerNoticeEvent;
  /** Aprovar/recusar uma PROPOSTA de remarcação (`rescheduleOfId`). */
  proposal: boolean;
  /** Remarcação de um pedido que aguardava aprovação (a equipe confirmou em outro horário). */
  fromPending: boolean;
  /** Remarcação: o agendamento antigo. Proposta: o original que ela substitui (ou não, se recusada). */
  previousAppointmentId?: string;
  previousStartTime?: number;
};

/** `needsAttention.code` do pedido vencido sem resposta (o mesmo `PROPOSAL_EXPIRED_CODE` da porta; aqui puro, sem importá-la). */
export const PROPOSAL_EXPIRED_NOTICE_CODE = "proposal_expired";

/**
 * Pedido vencido PELO PRAZO (auditoria de `expireProposalCore`: ator `system`/`job`, `metadata.proposalExpired`,
 * `expiredReason: "hold_expired"`, ou `"no_receipt"` quando faltou o comprovante do sinal, com texto próprio). O que vence porque o horário passou não avisa (o horário já foi). Proposta de remarcação
 * leva o original para o texto ("o horário de T0 continua marcado").
 */
export function classifyExpiredAct(input: {
  actor: { type: string; via?: string };
  appointment: { status: string; rescheduleOfId?: string };
  metadata?: Record<string, unknown>;
}): ActClassification | null {
  const md = input.metadata ?? {};
  if (input.actor.type !== "system" || input.actor.via !== "job") return null;
  if (md.proposalExpired !== true || (md.expiredReason !== "hold_expired" && md.expiredReason !== "no_receipt") || input.appointment.status !== "pending_approval") return null;
  const r = input.appointment.rescheduleOfId;
  return { event: "expired", proposal: !!r, fromPending: false, ...(r ? { previousAppointmentId: r } : {}) };
}

/**
 * Lê os MESMOS fatos que a auditoria do ato grava (`recordAppointmentAudit`) e decide o aviso. Só a classe `staff` avisa
 * (tela, Copiloto, REST/MCP); IA, link, mensagem do humano e job nunca. Desfazer (`metadata.undo`) nunca avisa. Marcar
 * horário novo, trocar sala/profissional, fechamento de sala e mudanças de presença (confirmar, chegou, atendido,
 * faltou) não avisam. Cancelamento que a equipe só REGISTRA ("o cliente cancelou", `byClass: "client"`) não avisa.
 */
export function classifyStaffAct(input: {
  actorClass: "staff" | "ai" | "system";
  action: "create" | "update";
  appointment: { status: string; rescheduleOfId?: string; cancelledFromStatus?: string; needsAttentionCode?: string };
  beforeStatus?: string;
  beforeStart?: number;
  metadata?: Record<string, unknown>;
}): ActClassification | null {
  if (input.actorClass !== "staff") return null;
  const md = input.metadata ?? {};
  if (md.undo === true) return null;
  const a = input.appointment;
  // Auditoria do agendamento NOVO de uma remarcação direta (`finalizeBooking` com `reschedule`).
  if (input.action === "update" && typeof md.rescheduledFromId === "string") {
    return {
      event: "rescheduled",
      proposal: false,
      fromPending: input.beforeStatus === "pending_approval",
      previousAppointmentId: md.rescheduledFromId,
      ...(input.beforeStart !== undefined ? { previousStartTime: input.beforeStart } : {}),
    };
  }
  if (md.statusChange !== true) return null;
  if (a.status === "scheduled" && input.beforeStatus === "pending_approval") {
    return { event: "approved", proposal: !!a.rescheduleOfId, fromPending: false, ...(a.rescheduleOfId ? { previousAppointmentId: a.rescheduleOfId } : {}) };
  }
  if (a.status === "cancelled" && md.byClass === "staff") {
    const wasPending = (a.cancelledFromStatus ?? input.beforeStatus) === "pending_approval";
    // Pedido que já VENCEU (`proposal_expired`, a vaga foi liberada): recusar depois não avisa de novo. Sem isto saía
    // "Não foi possível confirmar" dias depois; o vencimento tem aviso próprio (opcional, `expired`).
    if (wasPending && a.needsAttentionCode === PROPOSAL_EXPIRED_NOTICE_CODE) return null;
    return {
      event: wasPending ? "declined" : "cancelled",
      proposal: wasPending && !!a.rescheduleOfId,
      fromPending: false,
      ...(wasPending && a.rescheduleOfId ? { previousAppointmentId: a.rescheduleOfId } : {}),
    };
  }
  return null;
}

/**
 * Espera do aviso de um ato da IA (remarcou/cancelou a pedido do cliente). O cliente só "já sabe" se a resposta da IA
 * daquela rodada SAIU; ela é gravada DEPOIS da tool (mais uma rodada do modelo, juiz, voz) e pode ser descartada (repasse,
 * pausa, teto de respostas, lock perdido, erro com novas tentativas em 5 s/30 s/2 min). A entrega espera isso.
 */
export const AI_ACT_NOTICE_DELAY_MS = 3 * 60_000;
/** Teto da espera: com o turno da IA ainda em andamento (fila `processing`/`pending` da conversa) a entrega adia até aqui. */
export const AI_ACT_NOTICE_MAX_WAIT_MS = 15 * 60_000;

/**
 * Ato da IA (a pedido do cliente) que entra na fila do aviso caso a resposta dela não saia: só a MUDANÇA do horário
 * marcado (remarcar direto; cancelar o que estava marcado/confirmado). Fora, de propósito: desistência de pedido pendente
 * (o texto seria o da recusa, "Não foi possível confirmar", que culparia a equipe pelo que o cliente pediu) e pedido de
 * troca (não muda o horário; a aprovação/recusa da equipe avisa depois). Os fora seguem "o cliente já sabe".
 */
export function classifyAiAct(input: {
  action: "create" | "update";
  appointment: { status: string; rescheduleOfId?: string; cancelledFromStatus?: string; needsAttentionCode?: string };
  beforeStatus?: string;
  beforeStart?: number;
  metadata?: Record<string, unknown>;
}): ActClassification | null {
  const md = input.metadata ?? {};
  if (md.undo === true) return null;
  // Mesmos fatos da auditoria, lidos como se fosse a equipe (o cancelamento da IA chega com `byClass: "client"`).
  const c = classifyStaffAct({ ...input, actorClass: "staff", metadata: { ...md, byClass: "staff" } });
  if (!c || c.proposal) return null;
  if (c.event === "rescheduled") return c.fromPending ? null : c;
  return c.event === "cancelled" ? c : null;
}

// ---------------------------------------------------------------------------
// Reconciliação: o que o cliente CONHECE x o estado ATUAL (a decisão de enviar)
// ---------------------------------------------------------------------------

/** Situação do horário do ponto de vista do cliente: pedido aguardando, marcado ou cancelado. */
export const NOTICE_STATUSES = ["pending", "booked", "cancelled"] as const;
export type NoticeStatus = (typeof NOTICE_STATUSES)[number];
export const noticeStatusValidator = v.union(v.literal("pending"), v.literal("booked"), v.literal("cancelled"));
export type NoticeState = { status: NoticeStatus; startTime: number };

/** Status do agendamento → situação para o cliente (`null` = fora do que o aviso descreve: chegou, atendido, faltou, remarcado). */
export function noticeStatusOf(status: string): NoticeStatus | null {
  if (status === "pending_approval") return "pending";
  if (status === "scheduled" || status === "confirmed") return "booked";
  if (status === "cancelled") return "cancelled";
  return null;
}

/** O que o cliente conhecia ANTES deste ato (quando não há aviso anterior da cadeia para herdar). */
export function knownBeforeAct(c: ActClassification, startTime: number): NoticeState {
  switch (c.event) {
    case "rescheduled":
      return { status: c.fromPending ? "pending" : "booked", startTime: c.previousStartTime ?? startTime };
    case "approved":
    case "declined":
    case "expired":
    case "deposit_reminder":
      return { status: "pending", startTime };
    case "cancelled":
      return { status: "booked", startTime };
  }
}

export type ReconciledNotice = {
  event: CustomerNoticeEvent;
  /** Horário que o texto cita como "quando" (o atual; no cancelamento/recusa, o que o cliente conhece). */
  startTime: number;
  previousStartTime?: number;
  fromPending: boolean;
};

/**
 * A ÚNICA decisão de "o que dizer" de um aviso que não é proposta: compara o que o cliente conhece com o estado atual do
 * agendamento vivo da cadeia, no momento da entrega. Qualquer sequência de atos (inclusive desfazeres) dentro da janela
 * resulta em no máximo UMA mensagem, que descreve a diferença; sem diferença, `null` (nada sai).
 * pedido → marcado = aprovado (em outro horário = "confirmado em outro horário"); pedido → cancelado = recusa;
 * marcado → cancelado = cancelamento citando o horário conhecido; horário diferente = "de <conhecido> para <atual>".
 * Cancelado → ativo no MESMO horário só acontece por desfazer depois do aviso: nada sai (a equipe é alertada pela prévia
 * do desfazer, `getUndoNoticeState`).
 */
export function reconcileCustomerNotice(known: NoticeState, current: NoticeState): ReconciledNotice | null {
  const moved = current.startTime !== known.startTime;
  if (current.status === "cancelled") {
    if (known.status === "cancelled") return null;
    return { event: known.status === "pending" ? "declined" : "cancelled", startTime: known.startTime, fromPending: false };
  }
  if (known.status === "pending" && current.status === "booked") {
    return moved
      ? { event: "rescheduled", startTime: current.startTime, previousStartTime: known.startTime, fromPending: true }
      : { event: "approved", startTime: current.startTime, fromPending: false };
  }
  if (known.status === "booked" && current.status === "pending") return null;
  if (!moved) return null;
  return { event: "rescheduled", startTime: current.startTime, previousStartTime: known.startTime, fromPending: false };
}

/** Chave de idempotência: o mesmo ato (mesmo relógio `now`) do mesmo agendamento ou grupo gera UM aviso. */
export function customerNoticeDedupeKey(args: { appointmentId: string; partyKey?: string; event: CustomerNoticeEvent; actAt: number }): string {
  const who = args.partyKey ? `p:${args.partyKey}` : `a:${args.appointmentId}`;
  return `${who}:${args.event}:${args.actAt}`;
}

// ---------------------------------------------------------------------------
// Texto
// ---------------------------------------------------------------------------

export type CustomerNoticeTextInput = {
  event: CustomerNoticeEvent;
  serviceName: string;
  /** Início do agendamento do evento (o novo, na remarcação; o proposto, na proposta). */
  startTime: number;
  /** Remarcação/proposta: o horário anterior. */
  previousStartTime?: number;
  proposal?: boolean;
  fromPending?: boolean;
  /** Proposta recusada: situação do horário original agora (ativo marcado, ainda pedido, ou nenhum). */
  previousState?: "scheduled" | "pending" | "gone";
  /** Grupo: pessoas no agendamento (1 = sem grupo). */
  partySize?: number;
  /** Pedido com sinal: até quando o comprovante segura a vaga (lembrete) e se a vaga caiu por falta dele (vencido). */
  deposit?: { dueAt: number; expired: boolean };
  now: number;
  tz: string;
};

type Parts = { svc: string; when: string; prev: string; party: number; due: string };

/**
 * Conjunto de textos (ponto de extensão do texto editável por org: um conjunto alternativo com as MESMAS funções).
 * Regras: começa com "Olá!", termina dizendo o que o cliente pode fazer, nunca cita recurso, motivo, preço nem a pessoa da equipe.
 */
export type CustomerNoticeTemplates = {
  rescheduled: (p: Parts) => string;
  rescheduledFromPending: (p: Parts) => string;
  cancelled: (p: Parts) => string;
  approved: (p: Parts) => string;
  approvedProposal: (p: Parts) => string;
  declined: (p: Parts) => string;
  declinedProposalKeepsScheduled: (p: Parts) => string;
  declinedProposalKeepsPending: (p: Parts) => string;
  declinedProposal: (p: Parts) => string;
  /** Pedido vencido pelo prazo (sem culpar ninguém). */
  expired: (p: Parts) => string;
  /** Pedido de REMARCAÇÃO vencido com o horário original ainda marcado. */
  expiredProposalKeepsScheduled: (p: Parts) => string;
  /** Vaga solta porque o comprovante do sinal não chegou. */
  expiredNoReceipt: (p: Parts) => string;
  /** Antes do fim do prazo do sinal. */
  depositReminder: (p: Parts) => string;
};

const slotOf = (p: Parts) => (p.party > 1 ? `o horário de ${p.svc} para ${p.party} pessoas` : `seu horário de ${p.svc}`);
const requestOf = (p: Parts) => (p.party > 1 ? `o pedido de ${p.svc} para ${p.party} pessoas` : `seu pedido de ${p.svc}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const DEFAULT_CUSTOMER_NOTICE_TEMPLATES: CustomerNoticeTemplates = {
  rescheduled: (p) => `Olá! ${cap(slotOf(p))} foi remarcado: de ${p.prev} para ${p.when}. Se esse horário não for bom, é só responder por aqui.`,
  rescheduledFromPending: (p) => `Olá! ${cap(requestOf(p))} para ${p.prev} foi confirmado em outro horário: ${p.when}. Se esse horário não for bom, é só responder por aqui.`,
  cancelled: (p) => `Olá! ${cap(slotOf(p))} de ${p.when} foi cancelado. Se quiser marcar outro horário, é só responder por aqui.`,
  approved: (p) => `Olá! ${cap(requestOf(p))} foi aprovado: está marcado para ${p.when}.`,
  approvedProposal: (p) => `Olá! A remarcação foi aprovada: ${slotOf(p)} passou de ${p.prev} para ${p.when}.`,
  declined: (p) => `Olá! Não foi possível confirmar ${requestOf(p)} para ${p.when}. Se quiser, responda por aqui que vemos outro horário.`,
  declinedProposalKeepsScheduled: (p) => `Olá! Não foi possível remarcar ${slotOf(p)} para ${p.when}. O horário de ${p.prev} continua marcado.`,
  declinedProposalKeepsPending: (p) => `Olá! Não foi possível remarcar ${requestOf(p)} para ${p.when}. O pedido de ${p.prev} continua aguardando a confirmação da equipe.`,
  declinedProposal: (p) => `Olá! Não foi possível remarcar ${slotOf(p)} para ${p.when}. Se quiser, responda por aqui que vemos outro horário.`,
  expired: (p) => `Olá! ${cap(requestOf(p))} para ${p.when} não foi confirmado a tempo e a vaga foi liberada. Se ainda quiser, é só pedir um novo horário por aqui.`,
  expiredProposalKeepsScheduled: (p) => `Olá! O pedido para remarcar ${slotOf(p)} para ${p.when} não foi confirmado a tempo. O horário de ${p.prev} continua marcado.`,
  expiredNoReceipt: (p) => `Olá! O comprovante do sinal não chegou a tempo e a vaga de ${p.svc} para ${p.when} foi liberada. Se você já pagou, envie o comprovante por aqui que a equipe confere. Se quiser outro horário, é só responder.`,
  depositReminder: (p) => `Olá! ${cap(requestOf(p))} para ${p.when} ainda está aguardando o comprovante do sinal. Envie a imagem ou o arquivo por aqui até as ${p.due} para não perder a vaga.`,
};

/** Nome do serviço numa linha, sem controle nem marcação (é texto da org, mas vai ao cliente). */
function cleanServiceName(name: string): string {
  const one = name.replace(/[\u0000-\u001f\u007f*_~`]/g, " ").replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 59)}…` : one || "atendimento";
}

export function buildCustomerNoticeText(input: CustomerNoticeTextInput, templates: CustomerNoticeTemplates = DEFAULT_CUSTOMER_NOTICE_TEMPLATES): string {
  const p: Parts = {
    svc: cleanServiceName(input.serviceName),
    when: formatSlotText(input.startTime, input.now, input.tz),
    prev: input.previousStartTime !== undefined ? formatSlotText(input.previousStartTime, input.now, input.tz) : "",
    party: Math.max(1, Math.floor(input.partySize ?? 1)),
    due: input.deposit ? formatTimeLabel(minutesOfDay(input.deposit.dueAt, input.tz)) : "",
  };
  const hasPrev = input.previousStartTime !== undefined;
  switch (input.event) {
    case "rescheduled":
      if (!hasPrev) return templates.approved(p);
      return input.fromPending ? templates.rescheduledFromPending(p) : templates.rescheduled(p);
    case "cancelled":
      return templates.cancelled(p);
    case "approved":
      return input.proposal && hasPrev ? templates.approvedProposal(p) : templates.approved(p);
    case "declined":
      if (!input.proposal || !hasPrev) return templates.declined(p);
      if (input.previousState === "scheduled") return templates.declinedProposalKeepsScheduled(p);
      if (input.previousState === "pending") return templates.declinedProposalKeepsPending(p);
      return templates.declinedProposal(p);
    case "deposit_reminder":
      return templates.depositReminder(p);
    case "expired":
      if (input.deposit?.expired) return templates.expiredNoReceipt(p);
      return input.proposal && hasPrev && input.previousState === "scheduled" ? templates.expiredProposalKeepsScheduled(p) : templates.expired(p);
  }
}

/** Canal em PT-BR para a tela ("O cliente será avisado pelo WhatsApp"). */
export type CustomerNoticeChannelLabel = "WhatsApp" | "Instagram" | "Messenger";
