/**
 * Aviso ao cliente (item 8), regras PURAS da tela: quando a linha aparece, quando o botão espera o plano, o que
 * mandar em `notifyCustomer` e o aviso de "Desfazer" depois que o cliente já recebeu a mensagem.
 * Os rótulos dos motivos vêm do servidor (`reasonLabel`): nada é inventado aqui.
 */

export type NoticeEvent = "rescheduled" | "cancelled" | "approved" | "declined";

/** Retorno de `schedulingCustomerNotices.getCustomerNoticePlan`. */
export interface CustomerNoticePlanView {
  willNotify: boolean;
  channel?: string;
  reason?: string;
  reasonLabel?: string;
}

/** Linha de `schedulingCustomerNotices.listForAppointment`. Campos além de `status` podem faltar (leitor com menos acesso). */
export interface CustomerNoticeRowView {
  event: NoticeEvent;
  status: "pending" | "sent" | "skipped";
  reason?: string;
  reasonLabel?: string;
  channel?: string;
  createdAt: number;
  decidedAt?: number;
  conversationId?: string;
}

export const NOTICE_EVENT_PT: Record<NoticeEvent, string> = {
  rescheduled: "remarcação",
  cancelled: "cancelamento",
  approved: "aprovação",
  declined: "recusa",
};

/** `undefined` = ainda carregando; `null` = sem plano (sem acesso ou módulo desligado). */
export type NoticePlanState = "loading" | "hidden" | "unavailable" | "will";

export function noticePlanState(plan: CustomerNoticePlanView | null | undefined): NoticePlanState {
  if (plan === undefined) return "loading";
  if (plan === null || plan.reason === "org_disabled" || plan.reason === "event_disabled") return "hidden";
  return plan.willNotify ? "will" : "unavailable";
}

/** O botão de confirmar espera o plano chegar: sem isso o aviso saía antes de a linha ter aparecido. */
export const noticeBlocksConfirm = (plan: CustomerNoticePlanView | null | undefined): boolean => plan === undefined;

/** Só uma ação de 1 toque que AVISARIA o cliente ganha confirmação; sem aviso (desligado, motivo) continua 1 toque. */
export const noticeNeedsConfirm = (plan: CustomerNoticePlanView | null | undefined): boolean => noticePlanState(plan) === "will";

/** Argumento das mutations: `{ notifyCustomer: false }` só quando o cliente seria avisado e a pessoa marcou "Não avisar". */
export function notifyArgs(plan: CustomerNoticePlanView | null | undefined, skip: boolean): { notifyCustomer?: false } {
  return skip && plan?.willNotify ? { notifyCustomer: false } : {};
}

/** Eventos de aviso que o "Desfazer" de um agendamento neste status desfaz (vazio = nenhum aviso envolvido). */
export function undoNoticeEvents(status: string): NoticeEvent[] {
  // Só cancelar/recusar tem "Desfazer" de status (`UNDO_TARGETS`): aprovar não se desfaz por aqui.
  if (status === "cancelled") return ["cancelled", "declined"];
  return [];
}

export interface UndoNoticeWarning {
  kind: "sent" | "pending";
  event: NoticeEvent;
  conversationId?: string;
}

/** Aviso mais recente de um dos eventos: `sent` (já recebeu) ou `pending` (ainda não saiu). `skipped` não pede nada. */
export function undoNoticeWarning(rows: readonly CustomerNoticeRowView[] | null | undefined, events: readonly NoticeEvent[]): UndoNoticeWarning | null {
  if (!rows || events.length === 0) return null;
  const latest = rows.filter((r) => events.includes(r.event)).sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!latest || latest.status === "skipped") return null;
  return { kind: latest.status, event: latest.event, ...(latest.conversationId ? { conversationId: latest.conversationId } : {}) };
}

/** Texto do aviso antes de desfazer. */
export function undoNoticeText(w: UndoNoticeWarning): string {
  return w.kind === "sent"
    ? `O cliente já recebeu o aviso de ${NOTICE_EVENT_PT[w.event]}. Desfazer não avisa de novo: combine com ele pela conversa.`
    : "O aviso ao cliente ainda não saiu e será cancelado.";
}

/** Linha da história do agendamento. Campo ausente (leitor sem detalhe) não quebra: "não avisado" genérico. */
export function noticeHistoryText(r: CustomerNoticeRowView, when: string): string {
  const ev = NOTICE_EVENT_PT[r.event];
  if (r.status === "sent") return `Cliente avisado pelo ${r.channel ?? "WhatsApp"} (${ev}) em ${when}`;
  if (r.status === "pending") return `Aviso ao cliente (${ev}) sai em instantes`;
  return r.reasonLabel ? `Cliente não avisado (${ev}): ${r.reasonLabel}` : `Cliente não avisado (${ev})`;
}
