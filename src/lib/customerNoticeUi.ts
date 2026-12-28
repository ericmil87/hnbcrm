/**
 * Aviso ao cliente (item 8), regras PURAS da tela: quando a linha aparece, quando o botão espera o plano, o que
 * mandar em `notifyCustomer` e o aviso de "Desfazer" depois que o cliente já recebeu a mensagem.
 * Os rótulos dos motivos vêm do servidor (`reasonLabel`): nada é inventado aqui.
 */

import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type NoticeEvent = "rescheduled" | "cancelled" | "approved" | "declined" | "expired" | "deposit_reminder";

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
  /** Entrega real da mensagem (só em `sent`): `failed` = o canal recusou ("não entregue"). */
  delivery?: "sent" | "failed" | "pending";
  reason?: string;
  reasonLabel?: string;
  channel?: string;
  createdAt: number;
  decidedAt?: number;
  conversationId?: string;
}

/** Espelho de `CUSTOMER_NOTICE_EVENT_LABEL` (`convex/lib/schedCustomerNotice.ts`; não importado para não puxar código do servidor): a paridade é testada. */
export const NOTICE_EVENT_PT: Record<NoticeEvent, string> = defineCopy(() => ({
  rescheduled: t`remarcação`,
  cancelled: t`cancelamento`,
  approved: t`aprovação do pedido`,
  declined: t`recusa do pedido`,
  expired: t`pedido vencido sem resposta`,
  deposit_reminder: t`lembrete do comprovante do sinal`,
}));

/** Retorno de `schedulingCustomerNotices.getUndoNoticeState`: `null` = sem acesso (nada aparece); `{}` = cliente não avisado. */
export type UndoNoticeStateView = { customerAlreadyNotified?: { event: NoticeEvent; sentAt: number; conversationId?: string } } | null;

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

/**
 * O que dizer antes de desfazer. `sent` vem do servidor (`getUndoNoticeState.customerAlreadyNotified`: ele sabe qual ato o
 * desfazer desfaria); `pending` (os 10 s, ainda não saiu) vem de `listForAppointment`, no evento compatível.
 */
export function undoNoticeWarning(
  state: UndoNoticeStateView | undefined,
  rows: readonly CustomerNoticeRowView[] | null | undefined,
  events: readonly NoticeEvent[]
): UndoNoticeWarning | null {
  const sent = state?.customerAlreadyNotified;
  if (sent) return { kind: "sent", event: sent.event, ...(sent.conversationId ? { conversationId: sent.conversationId } : {}) };
  if (state === null || !rows || events.length === 0) return null;
  const latest = rows.filter((r) => events.includes(r.event)).sort((a, b) => b.createdAt - a.createdAt)[0];
  return latest?.status === "pending" ? { kind: "pending", event: latest.event } : null;
}

/** Texto do aviso antes de desfazer. */
export function undoNoticeText(w: UndoNoticeWarning): string {
  const evento = NOTICE_EVENT_PT[w.event];
  return w.kind === "sent"
    ? t`O cliente já recebeu o aviso de ${evento}. Combine com ele pela conversa (o desfazer não manda mensagem).`
    : t`O aviso ao cliente ainda não saiu e será cancelado.`;
}

/** Tom da linha da história: `error` (não entregue) ganha cor e ícone de alerta; `muted` é o resto. */
export type HistoryTone = "muted" | "error";

/**
 * Entrega real da mensagem já enviada (`delivery`, só em linhas `sent`): `failed` = o canal recusou ("não entregue"),
 * `pending` = ainda sem confirmação ("enviando…"), ausente ou `sent` = como sempre.
 */
export function deliveryState(status: string, delivery: "sent" | "failed" | "pending" | undefined): "ok" | "failed" | "pending" {
  if (status !== "sent") return "ok";
  return delivery === "failed" ? "failed" : delivery === "pending" ? "pending" : "ok";
}

/** Linha da história do agendamento com o tom. Campo ausente (leitor sem detalhe) não quebra: "não avisado" genérico. */
export function noticeHistoryView(r: CustomerNoticeRowView, when: string): { text: string; tone: HistoryTone; failed: boolean } {
  const ev = NOTICE_EVENT_PT[r.event];
  const d = deliveryState(r.status, r.delivery);
  if (d === "failed") return { text: t`Aviso não entregue ao cliente (${ev}) em ${when}`, tone: "error", failed: true };
  if (d === "pending") return { text: t`Enviando aviso ao cliente (${ev})…`, tone: "muted", failed: false };
  return { text: noticeHistoryText(r, when), tone: "muted", failed: false };
}

/** Linha da história do agendamento. Campo ausente (leitor sem detalhe) não quebra: "não avisado" genérico. */
export function noticeHistoryText(r: CustomerNoticeRowView, when: string): string {
  const ev = NOTICE_EVENT_PT[r.event];
  if (r.status === "sent") {
    const canal = r.channel ?? "WhatsApp";
    return t`Cliente avisado pelo ${canal} (${ev}) em ${when}`;
  }
  if (r.status === "pending") return t`Aviso ao cliente (${ev}) sai em instantes`;
  const motivo = r.reasonLabel;
  return motivo ? t`Cliente não avisado (${ev}): ${motivo}` : t`Cliente não avisado (${ev})`;
}
