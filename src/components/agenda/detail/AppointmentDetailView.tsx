import { t as tr } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { ChevronRight, MoreHorizontal } from "lucide-react";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Menu, type MenuItem } from "@/components/ui/Menu";
import { AppointmentStatusChip } from "@/components/agenda/AppointmentStatusChip";
import { AppointmentOriginBadge } from "@/components/agenda/AppointmentOriginBadge";
import { DETAIL_COPY } from "@/lib/bookingCopy";
import { VOCAB } from "@/lib/vocab";
import { zonedDateTimeLabel, zonedToday } from "@/lib/agendaZone";
import {
  actionLabel,
  appointmentHistory,
  availableActions,
  BAR_LABEL,
  detailBarLayout,
  isProposalExpired,
  type DetailAction,
  type HistoryInput, isFutureDay } from "@/lib/appointmentActions";
import { joinNames, longRangePhrase } from "@/lib/bookingFlow";
import { HUMAN_UNDO_COPY } from "@/lib/agendaHumanConfirm";
import { partyHeading, type PartyView } from "@/lib/agendaParty";
import { zonedTimeLabel } from "@/lib/agendaZone";
import { fillVocab } from "@/lib/agendaCopy";
import { depositNotice, depositState, type DepositInfo } from "@/lib/agendaDeposit";

const t = DETAIL_COPY;

export interface DetailAppointment extends HistoryInput {
  status: string;
  serviceName: string;
  startTime: number;
  endTime: number;
  contactName?: string;
  guestName?: string;
  notes?: string;
  resources: ReadonlyArray<{ name: string; allocated?: boolean }>;
  rescheduleOfId?: string;
  needsAttention?: { code: string };
  /** Sinal pago registrado pela equipe. */
  depositPaid?: { cents: number };
}

export interface AppointmentDetailViewProps {
  appointment: DetailAppointment;
  openConflicts: number;
  tz: string;
  /** Minuto atual (UTC ms). */
  now: number;
  canEdit: boolean;
  busy: boolean;
  /** A aprovação falhou por proposta vencida/que não vale mais. */
  proposalBroken: boolean;
  /** O servidor disse que não há o que desfazer. */
  undoUnavailable: boolean;
  onAction: (action: DetailAction) => void;
  /** "Abrir conversa" (ausente = sem o atalho). */
  onOpenConversation?: () => void;
  /** C1: o sistema marcou/aprovou a partir de uma confirmação no WhatsApp e a janela de 24 h ainda vale (`humanConfirmUndoKind`). */
  humanUndo?: "created" | "approved" | null;
  onUndoHumanConfirm?: () => void;
  /** "Resolver" no topo, para agendamento com `needsAttention` (sem lugar); ausente = sem o botão. */
  onResolve?: () => void;
  /** `getAppointment.partyNeedsResolve`: um irmão do pedido de grupo está sem lugar (o servidor recusa aprovar o grupo). */
  partyNeedsResolve?: boolean;
  /** Telefone do contato já formatado pelo servidor (ausente = sem contato ou sem número). */
  contactPhone?: string;
  /** Remarcação: o outro lado ("Remarcado para ..." no antigo, "Remarcado de ..." no novo). Sem `onOpen` é só texto. */
  rescheduleLinks?: ReadonlyArray<{ text: string; onOpen?: () => void }>;
  /** `getAppointment.party`: "Grupo de N" e os irmãos que o leitor vê. Ausente = não é grupo. */
  party?: PartyView;
  /** `getAppointment.depositInfo`: sinal do pedido (comprovante recebido, faltando ou atrasado). Ausente = pedido sem sinal. */
  deposit?: DepositInfo;
  /** Logo abaixo dos dados: sinal pago e ligação com o contato (`AppointmentExtras`). */
  extras?: ReactNode;
  /** Abre o detalhe de um irmão (ausente = só texto). */
  onOpenSibling?: (appointmentId: string) => void;
}

/** Conteúdo do painel do agendamento, só por props: dados, status, origem, avisos, ações e histórico. */
export function AppointmentDetailView({
  appointment: appt,
  openConflicts,
  tz,
  now,
  canEdit,
  busy,
  proposalBroken,
  undoUnavailable,
  onAction,
  onOpenConversation,
  humanUndo = null,
  onUndoHumanConfirm,
  onResolve,
  contactPhone,
  partyNeedsResolve,
  rescheduleLinks,
  party,
  deposit,
  extras,
  onOpenSibling,
}: AppointmentDetailViewProps) {
  const expired = isProposalExpired(appt.status, appt.startTime, now, appt.needsAttention?.code);
  const actions = availableActions({
    status: appt.status,
    canEdit,
    startTime: appt.startTime,
    now,
    isRescheduleProposal: Boolean(appt.rescheduleOfId),
    needsAttentionCode: appt.needsAttention?.code,
    undoUnavailable,
    partyNeedsResolve,
    unallocated: appt.resources.some((r) => r.allocated === false),
    futureDay: isFutureDay(zonedToday(appt.startTime, tz), zonedToday(now, tz)),
  });
  // Proposta que não vale mais (vencida ou falhou ao aprovar): a saída é recusar, então o destaque vai para "Recusar".
  const sinal = depositState(appt.status, deposit, appt.depositPaid);
  const declineFirst = expired || proposalBroken;
  const who = appt.contactName ?? appt.guestName ?? "";
  const where = joinNames(appt.resources.map((r) => r.name));
  const history = appointmentHistory(appt);

  const bar = detailBarLayout(actions, declineFirst);
  const otherItems: MenuItem[] = bar.menu.map((action) => ({
    id: action,
    label: actionLabel(action),
    onSelect: () => onAction(action),
    danger: action === "cancel",
    disabled: busy,
  }));
  const rows: Array<[string, string]> = [
    ...(who ? ([[t.fields.client, who]] as Array<[string, string]>) : []),
    ...(contactPhone ? ([[t.fields.phone, contactPhone]] as Array<[string, string]>) : []),
    [t.fields.service, appt.serviceName],
    [t.fields.when, longRangePhrase(appt.startTime, appt.endTime, tz)],
    ...(where ? ([[t.fields.where, where]] as Array<[string, string]>) : []),
    ...(appt.createdByName ? ([[t.fields.createdBy, appt.createdByName]] as Array<[string, string]>) : []),
    ...(appt.notes ? ([[t.fields.notes, appt.notes]] as Array<[string, string]>) : []),
  ];
  const notice = (text: string, role: "alert" | "status") => (
    <p role={role} className="rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary">
      {text}
    </p>
  );

  return (
    <div className="space-y-5 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <AppointmentStatusChip status={appt.status} expired={expired} />
        <AppointmentOriginBadge origin={appt.origin} />
      </div>

      {appt.status === "pending_approval" && !declineFirst && <p className="text-sm text-text-secondary">{t.proposalHint}</p>}
      {sinal && deposit && notice(depositNotice(sinal, deposit), sinal === "late" ? "alert" : "status")}
      {expired && sinal !== "expired" && sinal !== "late" && notice(t.proposalExpired, "alert")}
      {proposalBroken && !expired && notice(t.proposalBroken, "alert")}
      {openConflicts > 0 && notice(t.conflict, "status")}
      {partyNeedsResolve && appt.status === "pending_approval" && !expired && (
        <div className="space-y-2">
          {notice(t.partyNeedsResolve, "status")}
          <Link to="/app/calendario?pendencias=1" className="inline-flex min-h-11 items-center text-sm font-medium text-brand-600 underline underline-offset-2">
            {t.partyNeedsResolveLink}
          </Link>
        </div>
      )}
      {onResolve && canEdit && !expired && (appt.needsAttention || openConflicts > 0) && (
        <Button type="button" disabled={busy} onClick={onResolve}>
          {t.resolve}
        </Button>
      )}
      {rescheduleLinks?.map((link) =>
        link.onOpen ? (
          <Button key={link.text} type="button" variant="ghost" className="-ml-4 justify-start" onClick={link.onOpen}>
            {link.text}
            <ChevronRight size={16} aria-hidden="true" />
          </Button>
        ) : (
          <p key={link.text} className="text-sm text-text-secondary">{link.text}</p>
        )
      )}
      {undoUnavailable && <p role="status" className="text-sm text-text-secondary">{t.undoUnavailable}</p>}

      <dl className="space-y-3">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-caption text-text-muted">{label}</dt>
            <dd className="text-sm font-medium text-text-primary">{value}</dd>
          </div>
        ))}
      </dl>

      {extras}

      {partyHeading(party) && party && (
        <section aria-label={partyHeading(party)!} className="space-y-1">
          <h3 className="text-caption font-semibold uppercase tracking-wide text-text-muted">{partyHeading(party)}</h3>
          {party.siblings.length > 0 && (
            <ul className="space-y-1">
              {party.siblings.map((sb) => {
                const name = sb.shortName ?? t.party.siblings;
                // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia)
                const text = `${name}${sb.isTitular ? ` · ${t.party.titular}` : ""} · ${zonedTimeLabel(sb.startTime, tz)}`;
                return (
                  <li key={sb._id}>
                    {onOpenSibling ? (
                      <Button type="button" variant="ghost" className="-ml-4 min-h-11 justify-start"
                        // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (derivado de cópia)
                        aria-label={`${fillVocab(t.party.open, { nome: name })} (${zonedTimeLabel(sb.startTime, tz)})`} onClick={() => onOpenSibling(sb._id)}>
                        {text}
                        <ChevronRight size={16} aria-hidden="true" />
                      </Button>
                    ) : (
                      <p className="text-sm text-text-primary">{text}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {(bar.primary || bar.secondary || otherItems.length > 0) && (
        // Uma linha só (360 px): ação do momento + Remarcar + "⋯" com o resto (Cancelar primeiro). Rótulos curtos, sem quebra.
        <div className="flex flex-nowrap items-center gap-2" role="group" aria-label={VOCAB.scheduling.name}>
          {[bar.primary, bar.secondary].map((action) =>
            action ? (
              <Button
                key={action}
                type="button"
                variant={action === bar.primary ? (action === "decline" ? "danger" : "primary") : "secondary"}
                className="min-w-0 flex-1 whitespace-nowrap px-3"
                aria-label={BAR_LABEL[action] ? actionLabel(action) : undefined}
                disabled={busy}
                onClick={() => onAction(action)}
              >
                {BAR_LABEL[action] ?? actionLabel(action)}
              </Button>
            ) : null
          )}
          {otherItems.length > 0 && (
            <Menu
              ariaLabel={tr`Mais ações do horário`}
              items={otherItems}
              trigger={(triggerProps) => (
                <Button type="button" variant="secondary" iconOnly className="shrink-0" aria-label={tr`Mais ações do horário`} {...triggerProps}>
                  <MoreHorizontal size={18} aria-hidden="true" />
                </Button>
              )}
            />
          )}
        </div>
      )}

      {humanUndo && canEdit && onUndoHumanConfirm && (
        <div className="space-y-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3">
          <p className="text-sm text-text-primary">{HUMAN_UNDO_COPY[humanUndo].hint}</p>
          <Button type="button" variant="secondary" disabled={busy} onClick={onUndoHumanConfirm}>
            {HUMAN_UNDO_COPY[humanUndo].button}
          </Button>
        </div>
      )}

      {onOpenConversation && (
        <Button type="button" variant="ghost" className="-ml-4 justify-start" onClick={onOpenConversation}>
          {t.fields.openConversation}
        </Button>
      )}

      <section aria-label={t.history.title} className="space-y-2">
        <h3 className="text-caption font-semibold uppercase tracking-wide text-text-muted">{t.history.title}</h3>
        <ol className="space-y-1.5">
          {history.map((e, i) => (
            <li key={`${e.at}:${i}`} className="text-sm text-text-primary">
              <span className="tabular-nums text-text-muted">{zonedDateTimeLabel(e.at, tz)}</span> · {e.label}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
