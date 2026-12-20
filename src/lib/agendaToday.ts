/**
 * Cartão "Agenda de hoje" do Painel: regras PURAS. Lê as mesmas listas da página da Agenda (`listAgendaDay`,
 * `listPending`); aqui só se decide o que mostrar: os próximos horários do dia (até um limite), a conta das
 * pendências (para aprovar, sem lugar, sem desfecho) e quando o cartão existe.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { isActiveStatus } from "../../convex/lib/schedStatus";
import type { SchedStatus } from "../../convex/lib/schedStatus";
import type { OrgModules } from "@/hooks/useOrgModules";
import { fillVocab } from "./agendaCopy";
import { proposalExpired, type PendingCapped } from "./agendaPending";
import { zonedTimeLabel } from "./agendaZone";

/** Linhas do cartão antes do "Ver todos". */
export const TODAY_CARD_LIMIT = 5;

export const TODAY_COPY = defineCopy(() => ({
  title: t`Agenda de hoje`,
  empty: t`Nenhum horário marcado para hoje`,
  emptyHint: t`Quando alguém marcar, os horários aparecem aqui.`,
  allDone: t`Nada mais por hoje`,
  allDoneHint: t`Os horários de hoje já passaram.`,
  loading: t`Carregando a agenda de hoje…`,
  seeAll: t`Ver todos`,
  seeAllCount: t`Ver todos ('{n}')`,
  openAgenda: t`Abrir a agenda`,
  more: t`Há mais horários hoje`,
  moreHint: t`A lista é longa e só parte dela cabe aqui.`,
  book: t`Marcar horário`,
  pendingNone: t`Sem pendências`,
  pendingLink: t`Ver pendências`,
  pendingLabel: t`Pendências da agenda`,
  approvals: { one: t`'{n}' para aprovar`, many: t`'{n}' para aprovar` },
  conflicts: { one: t`'{n}' sem lugar`, many: t`'{n}' sem lugar` },
  noOutcome: { one: t`'{n}' sem desfecho`, many: t`'{n}' sem desfecho` },
}) as const);

/** O cartão existe com o módulo `scheduling` ligado e `agenda >= view_own`. Desligado ou sem acesso: nada aparece. */
export function showAgendaTodayCard(modules: Pick<OrgModules, "scheduling">, can: (category: "agenda", level: string) => boolean): boolean {
  return modules.scheduling === true && can("agenda", "view_own");
}

export interface TodayAppointment {
  _id: string;
  startTime: number;
  endTime: number;
  serviceName: string;
  status: string;
  contactName?: string;
  guestName?: string;
  needsAttention?: { code: string };
}

export interface TodayRow {
  id: string;
  time: string;
  service: string;
  /** Cliente, quando o servidor o entrega; `null` = não mostrar (ex.: só o serviço). */
  client: string | null;
  status: string;
  expired: boolean;
}

export interface TodayModel {
  /** Horários do dia que ainda não terminaram, no máximo `limit`. */
  rows: TodayRow[];
  /** Quantos horários que ainda não terminaram ficaram de fora do limite. */
  hidden: number;
  /** Total de horários que ainda não terminaram (as linhas mais as escondidas). */
  upcoming: number;
  /** Horários do dia, inclusive os que já passaram. */
  total: number;
  /** A leitura do servidor foi cortada: a lista pode estar incompleta e nunca vale como "vazio". */
  capped: boolean;
}

/**
 * Próximos horários do dia por início. Só status ATIVOS (`ACTIVE_STATUSES` do servidor): cancelado, remarcado e
 * faltou não entram em nada. `completed` é ativo no servidor, mas já foi atendido: conta no dia, não é "próximo".
 */
export function todayModel(appointments: readonly TodayAppointment[], now: number, tz: string, limit: number = TODAY_CARD_LIMIT, capped = false): TodayModel {
  const active = appointments.filter((a) => isActiveStatus(a.status as SchedStatus));
  // Só pelo início: o desempate fica na ordem do servidor (sort estável), que põe a titular do grupo primeiro.
  const sorted = [...active].sort((a, b) => a.startTime - b.startTime);
  const upcoming = sorted.filter((a) => a.endTime > now && a.status !== "completed");
  const rows = upcoming.slice(0, limit).map((a): TodayRow => {
    const name = a.contactName?.trim() || a.guestName?.trim() || null;
    return {
      id: a._id,
      time: zonedTimeLabel(a.startTime, tz),
      service: a.serviceName,
      client: name,
      status: a.status,
      expired: proposalExpired(a.status, a.startTime, now, a.needsAttention?.code),
    };
  });
  return { rows, hidden: Math.max(0, upcoming.length - rows.length), upcoming: upcoming.length, total: sorted.length, capped };
}

export interface TodayPending {
  approvals: number;
  conflicts: number;
  noOutcome: number;
}

export interface TodayPendingModel {
  /** Frases só das seções com algo ("3 para aprovar"); algum teto cortou: "50+ …". */
  parts: string[];
  total: number;
  /** Algum teto cortou: o total é um mínimo. */
  more: boolean;
}

/** Conta as três pendências do cartão (sugestões do WhatsApp ficam na fila da Agenda, não aqui). */
export function todayPendingModel(counts: TodayPending, capped: Pick<PendingCapped, "approvals" | "conflicts" | "noOutcome">): TodayPendingModel {
  const part = (n: number, isCapped: boolean, c: { one: string; many: string }): string | null =>
    n > 0 ? fillVocab(n === 1 ? c.one : c.many, { n: isCapped ? `${n}+` : n }) : null;
  const parts = [
    part(counts.approvals, capped.approvals, TODAY_COPY.approvals),
    part(counts.conflicts, capped.conflicts, TODAY_COPY.conflicts),
    part(counts.noOutcome, capped.noOutcome, TODAY_COPY.noOutcome),
  ].filter((p): p is string => p !== null);
  const total = counts.approvals + counts.conflicts + counts.noOutcome;
  return { parts, total, more: capped.approvals || capped.conflicts || capped.noOutcome };
}

/** Link da página da Agenda com a fila de pendências aberta. */
export const PENDING_HREF = "/app/calendario?pendencias=1";
export const AGENDA_HREF = "/app/calendario";
/** Abre a agenda direto na folha de marcar horário (a página lê `?nova=1` e limpa o parâmetro). */
export const NEW_BOOKING_HREF = "/app/calendario?nova=1";
export const AGENDA_DAY_HREF = "/app/calendario?visao=dia";
export const appointmentHref = (id: string): string => `/app/calendario?appt=${id}`;
