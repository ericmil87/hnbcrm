/**
 * Painel do agendamento (Agenda v2, B2): quais ações oferecer por status e permissão, e o histórico curto.
 * Espelha `convex/lib/schedStatus.ts` (transições da EQUIPE e destinos do desfazer); o servidor continua
 * sendo a barreira, isto só decide o que mostrar. Puro: `now` entra por argumento.
 */
import { UNDO_TARGETS, type SchedStatus } from "../../convex/lib/schedStatus";
import { UNDO_BOOKING_REASON } from "../../convex/lib/schedConstants";
import { mustResolveBeforeApprove } from "./agendaPlacement";
import { zonedDateTimeLabel, zonedWhenPhrase } from "./agendaZone";
import { fillVocab } from "./agendaCopy";
import { isExpiredProposal, originLabel } from "./agendaStatus";
import { DETAIL_COPY } from "./bookingCopy";
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

export type DetailAction =
  | "approve"
  | "decline"
  | "confirm"
  | "checkIn"
  | "complete"
  | "noShow"
  | "rebook"
  | "reschedule"
  | "cancel"
  | "swap"
  | "undo";

/** Ações de mudança de status (botões em destaque) e as demais (menu "Mais"). */
export interface DetailActions {
  status: DetailAction[];
  other: DetailAction[];
}

export interface ActionContext {
  status: string;
  canEdit: boolean;
  startTime: number;
  now: number;
  /** Proposta de remarcação da IA (aprove ou recuse antes de mexer no horário). */
  isRescheduleProposal?: boolean;
  /** `needsAttention.code` do agendamento (`proposal_expired` = o servidor já marcou a proposta como vencida). */
  needsAttentionCode?: string;
  /** O servidor já disse que não há o que desfazer (esconde "Desfazer"). */
  undoUnavailable?: boolean;
  /** `resources[].allocated === false` em algum recurso (ver `mustResolveBeforeApprove`). */
  unallocated?: boolean;
  /** `getAppointment.partyNeedsResolve`: um irmão do pedido de grupo está sem lugar (o servidor recusa aprovar o grupo). */
  partyNeedsResolve?: boolean;
  /** O horário é de um DIA depois de hoje (no fuso da org): "Chegou" e "Atendido" ainda não fazem sentido. */
  futureDay?: boolean;
}

/** Dia do horário depois de hoje no fuso da org (chaves `YYYY-MM-DD` comparam como texto). */
export function isFutureDay(startTimeLocalDate: string, todayLocalDate: string): boolean {
  return startTimeLocalDate > todayLocalDate;
}

/**
 * Sem lugar: recurso sem alocação e sem a marca `no_resource` (o operador já resolveu "por fora"; o servidor aceita).
 * Mesma regra de `agendaPlacement.mustResolveBeforeApprove` (fila e cartão rápido), pela forma que o painel tem.
 */
export function hasOpenPlacementConflict(ctx: Pick<ActionContext, "unallocated" | "needsAttentionCode">): boolean {
  return mustResolveBeforeApprove({ resources: ctx.unallocated ? [{ allocated: false }] : [], needsAttention: ctx.needsAttentionCode ? { code: ctx.needsAttentionCode } : undefined });
}

/** Proposta (aguardando aprovação) cujo início já passou: não dá mais para aprovar, só recusar. */
export function isProposalExpired(status: string, startTime: number, now: number, needsAttentionCode?: string): boolean {
  return isExpiredProposal({ status, startTime, needsAttention: needsAttentionCode ? { code: needsAttentionCode } : undefined }, now);
}

const NONE: DetailActions = { status: [], other: [] };

/** `view_own`/`view_all` (sem `agenda:edit`) não recebem ação alguma. */
export function availableActions(ctx: ActionContext): DetailActions {
  if (!ctx.canEdit) return NONE;
  const started = ctx.now >= ctx.startTime;
  const status = ctx.status as SchedStatus;
  const out: DetailActions = { status: [], other: [] };
  // Sem lugar: o servidor recusa aprovar e confirmar/chegou não fazem sentido; as saídas são resolver (botão "Resolver"),
  // trocar sala/profissional, remarcar ou cancelar. Já passou da hora: Atendido e Faltou fecham o conflito (como na fila
  // "sem desfecho"). `no_resource` segue o fluxo normal.
  if (hasOpenPlacementConflict(ctx)) {
    switch (status) {
      case "pending_approval":
        out.status.push("decline");
        if (!isProposalExpired(ctx.status, ctx.startTime, ctx.now, ctx.needsAttentionCode)) {
          if (!ctx.isRescheduleProposal) out.other.push("reschedule");
        } else out.status.push("rebook");
        break;
      case "scheduled":
      case "confirmed":
        if (started) out.status.push("complete", "noShow");
        out.other.push("reschedule", "swap", "cancel");
        break;
      case "checked_in":
        // A pessoa já está lá: concluir o atendimento continua valendo.
        out.status.push("complete");
        out.other.push("swap");
        break;
      default:
        break;
    }
    if ((UNDO_TARGETS[status] ?? []).length > 0 && !ctx.undoUnavailable) out.other.push("undo");
    return out;
  }
  switch (status) {
    case "pending_approval":
      // Vencida: aprovar falharia; as saídas são recusar ou marcar de novo (nunca aprovar nem remarcar a proposta).
      if (isProposalExpired(ctx.status, ctx.startTime, ctx.now, ctx.needsAttentionCode)) {
        out.status.push("decline", "rebook");
        break;
      }
      // Grupo com irmão sem lugar: o servidor recusa o grupo inteiro; esconde Aprovar; o painel aponta para a fila de pendências (o conflito é do irmão, sem "Resolver" aqui).
      if (!ctx.partyNeedsResolve) out.status.push("approve");
      out.status.push("decline");
      if (!ctx.isRescheduleProposal) out.other.push("reschedule");
      break;
    case "scheduled":
      out.status.push("confirm");
      if (!ctx.futureDay) out.status.push("checkIn", "complete");
      if (started) out.status.push("noShow");
      out.other.push("reschedule", "swap", "cancel");
      break;
    case "confirmed":
      if (!ctx.futureDay) out.status.push("checkIn", "complete");
      if (started) out.status.push("noShow");
      out.other.push("reschedule", "swap", "cancel");
      break;
    case "checked_in":
      out.status.push("complete");
      out.other.push("swap");
      break;
    default:
      break;
  }
  if ((UNDO_TARGETS[status] ?? []).length > 0 && !ctx.undoUnavailable) out.other.push("undo");
  return out;
}

/** Barra de ações do detalhe: até dois botões na mesma linha e o resto no menu "⋯". */
export interface DetailBar {
  /** Botão em destaque (a ação do momento). `null` = nenhuma ação de status. */
  primary: DetailAction | null;
  /** Segundo botão visível: "Remarcar" (ou "Marcar de novo" quando a proposta venceu). */
  secondary: DetailAction | null;
  /** O resto, no menu: ações de perigo (Cancelar, Recusar) primeiro, depois as demais na ordem de `availableActions`. */
  menu: DetailAction[];
}

/**
 * Arranjo da barra para o celular (uma linha em 360 px): ação do momento + Remarcar + "⋯". Cancelar NÃO fica visível
 * (três botões de texto não cabem em 328 px) e é o primeiro item do menu. Nada some: toda ação de `availableActions`
 * aparece exatamente uma vez (botão ou menu). `declineFirst` = proposta que não vale mais: o destaque é "Recusar".
 */
export function detailBarLayout(actions: DetailActions, declineFirst = false): DetailBar {
  const { status, other } = actions;
  const primary: DetailAction | null =
    declineFirst && status.includes("decline")
      ? "decline"
      : status.includes("checkIn")
        ? "checkIn" // no dia do horário, a recepção quer "Chegou"; "Confirmar" vai para o menu
        : (status.find((a) => a !== "decline" && a !== "noShow") ?? status[0] ?? null);
  const secondary: DetailAction | null = other.includes("reschedule")
    ? "reschedule"
    : status.includes("rebook") && primary !== "rebook"
      ? "rebook"
      : null;
  const rest = [...status, ...other].filter((a) => a !== primary && a !== secondary);
  const danger: DetailAction[] = rest.filter((a) => a === "cancel" || a === "decline");
  return { primary, secondary, menu: [...danger, ...rest.filter((a) => !danger.includes(a))] };
}

/** Rótulo curto do botão da barra (cabe em uma linha de 360 px); o nome acessível segue o rótulo completo. */
export const BAR_LABEL: Partial<Record<DetailAction, string>> = defineCopy(() => ({ approve: t`Aprovar`, decline: t`Recusar` }));

/**
 * "Remarcado para <dia hora> ›" no agendamento antigo e "Remarcado de <dia hora> ›" no novo, a partir do par
 * `rescheduledToId`/`rescheduledFromId` que `getAppointment` já devolve (o horário do outro lado vem de uma segunda
 * leitura do mesmo `getAppointment`). Sem o outro lado carregado (ou sem acesso a ele) não há link.
 */
export function rescheduleLinkOf(
  kind: "to" | "from",
  linkedId: string | undefined,
  linked: { startTime: number } | null | undefined,
  tz: string,
  onOpen?: (id: string) => void
): { text: string; onOpen?: () => void } | undefined {
  if (!linkedId || !linked) return undefined;
  const quando = zonedDateTimeLabel(linked.startTime, tz);
  const text = kind === "to" ? t`Remarcado para ${quando}` : t`Remarcado de ${quando}`;
  return { text, ...(onOpen ? { onOpen: () => onOpen(linkedId) } : {}) };
}

/** "Maria · Sessão · qui, 26/11 às 14:00": quem, o quê e quando, para a confirmação de aprovar/recusar não ser às cegas. */
export function appointmentSummary(a: { contactName?: string; guestName?: string; serviceName?: string; startTime: number }, tz: string): string {
  const who = a.contactName ?? a.guestName;
  return [who, a.serviceName, zonedWhenPhrase(a.startTime, tz)].filter(Boolean).join(" · ");
}

/** Rótulo do botão. */
export function actionLabel(action: DetailAction): string {
  return DETAIL_COPY.actions[action];
}

/** Mutation de status do servidor (`setAppointmentStatus.to`) para cada ação de status. */
export const STATUS_TARGET: Partial<Record<DetailAction, "scheduled" | "confirmed" | "checked_in" | "completed" | "no_show">> = {
  approve: "scheduled",
  confirm: "confirmed",
  checkIn: "checked_in",
  complete: "completed",
  noShow: "no_show",
};

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia) */
export const STATUS_TOAST: Partial<Record<DetailAction, string>> = {
  approve: DETAIL_COPY.toast.approved,
  confirm: DETAIL_COPY.toast.confirmed,
  checkIn: DETAIL_COPY.toast.checkedIn,
  complete: DETAIL_COPY.toast.completed,
  noShow: DETAIL_COPY.toast.noShow,
};
/* eslint-enable lingui/no-unlocalized-strings */

export interface HistoryInput {
  origin: string;
  createdAt: number;
  approvedAt?: number;
  clientConfirmedAt?: number;
  checkedInAt?: number;
  completedAt?: number;
  noShowAt?: number;
  cancelledAt?: number;
  cancelReason?: string;
  /** Presente no horário NOVO de uma remarcação (desfazer a remarcação o cancela com o motivo "Desfeito ao marcar"). */
  rescheduledFromId?: string;
  lateCancel?: boolean;
  /** Quem marcou (`getAppointment.createdByName`: membro, "IA", "Link público" ou "Sistema"). */
  createdByName?: string;
  /** Mudanças de status com o ator (`getAppointment.statusActors`, da auditoria). */
  statusActors?: ReadonlyArray<{ status: string; at: number; actorName?: string; undo?: boolean }>;
}

export interface HistoryEvent {
  at: number;
  label: string;
}

/** Nome do ator da ÚLTIMA mudança para `status` (ignora "Desfazer": o status restaurado não foi uma ação nova). */
function actorOfStatus(a: HistoryInput, status: string): string | undefined {
  const hit = (a.statusActors ?? []).filter((x) => x.status === status && !x.undo && x.actorName);
  return hit.length > 0 ? hit[hit.length - 1].actorName : undefined;
}

/** Histórico curto, do mais antigo ao mais novo, a partir dos carimbos do agendamento (no máximo 6). */
export function appointmentHistory(a: HistoryInput): HistoryEvent[] {
  const h = DETAIL_COPY.history;
  const by = (status: string, plain: string, withActor: string) => {
    const nome = actorOfStatus(a, status);
    return nome ? fillVocab(withActor, { nome }) : plain;
  };
  const creator = a.createdByName?.trim();
  const events: HistoryEvent[] = [
    { at: a.createdAt, label: creator ? fillVocab(h.createdBy, { nome: creator }) : fillVocab(h.created, { origem: originLabel(a.origin) }) },
  ];
  if (a.approvedAt) events.push({ at: a.approvedAt, label: by("scheduled", h.approved, h.approvedBy) });
  if (a.clientConfirmedAt) events.push({ at: a.clientConfirmedAt, label: by("confirmed", h.confirmed, h.confirmedBy) });
  if (a.checkedInAt) events.push({ at: a.checkedInAt, label: by("checked_in", h.checkedIn, h.checkedInBy) });
  if (a.completedAt) events.push({ at: a.completedAt, label: by("completed", h.completed, h.completedBy) });
  if (a.noShowAt) events.push({ at: a.noShowAt, label: by("no_show", h.noShow, h.noShowBy) });
  if (a.cancelledAt) {
    // O servidor grava `UNDO_BOOKING_REASON` ao desfazer; num horário vindo de remarcação o que se desfez foi a REMARCAÇÃO.
    const raw = a.cancelReason?.trim();
    const reason = raw === UNDO_BOOKING_REASON && a.rescheduledFromId ? t`remarcação desfeita` : raw;
    const head = by("cancelled", h.cancelled, h.cancelledBy);
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (não sei se é texto de interface)
    events.push({ at: a.cancelledAt, label: reason ? `${head}. ${fillVocab(h.reason, { motivo: reason })}` : head });
  }
  return events.sort((x, y) => x.at - y.at).slice(-6);
}

/**
 * Título do painel do agendamento conforme a situação ("Pedido aguardando aprovação", "Horário confirmado",
 * "Atendido"...). Sem agendamento (carregando, não encontrado) ou com status desconhecido, o genérico.
 */
export function detailPanelTitle(
  appointment: { status: string; startTime: number; needsAttention?: { code: string } | undefined } | null | undefined,
  now: number
): string {
  if (!appointment) return DETAIL_COPY.title;
  if (isExpiredProposal(appointment, now)) return DETAIL_COPY.titles.proposalExpired;
  return (DETAIL_COPY.titles as Record<string, string | undefined>)[appointment.status] ?? DETAIL_COPY.title;
}
