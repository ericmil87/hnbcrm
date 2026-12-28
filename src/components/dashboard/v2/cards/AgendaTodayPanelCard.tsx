import { AgendaTodayBody } from "@/components/agenda/AgendaTodayCardView";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useNow } from "@/hooks/useNow";
import { useOrgTimezoneOrNull } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { agendaAccess } from "@/lib/agendaAccess";
import { todayModel, todayPendingModel, type TodayModel, type TodayPendingModel } from "@/lib/agendaToday";
import { DEFAULT_ORG_TIMEZONE, zonedToday } from "@/lib/agendaZone";
import { api } from "../../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { statusOf } from "../data";

const HOUR_MS = 60 * 60_000;
/** Leituras pequenas (o dia e as filas): a recepção deixa a tela aberta e precisa ver o que entrou. */
const REREAD_MS = 5 * 60_000;

/** "Agenda de hoje" no Painel em três camadas: as leituras do cartão antigo, mas pontuais em vez de assinadas. */
export function AgendaTodayPanelCard({ organizationId, labels }: CardProps) {
  const { can } = usePermissions(organizationId);
  // Sem o fuso da conta, o "hoje" seria o do fuso padrão.
  const zone = useOrgTimezoneOrNull(organizationId);
  const tz = zone ?? DEFAULT_ORG_TIMEZONE;
  const clock = useNow();
  const hour = Math.floor(clock / HOUR_MS) * HOUR_MS;
  const day = useCardQuery(
    api.scheduling.listTodayAppointments,
    zone ? { organizationId, localDate: zonedToday(clock, tz), fromTime: hour } : "skip",
    { everyMs: REREAD_MS },
  );
  const pending = useCardQuery(api.scheduling.listPending, zone ? { organizationId, now: hour } : "skip", { everyMs: REREAD_MS });
  const queues = pending.data;
  return (
    <AgendaTodayPanelView
      status={statusOf(day)}
      day={day.data && todayModel(day.data.appointments, clock, tz, undefined, day.data.capped)}
      pending={
        queues
          ? todayPendingModel({ approvals: queues.approvals.length, conflicts: queues.conflicts.length, noOutcome: queues.noOutcome.length }, queues.capped)
          : pending.status === "error"
            ? undefined
            : null
      }
      canBook={agendaAccess(can).canEdit}
      labels={labels}
      onRetry={day.retry}
    />
  );
}

export interface AgendaTodayPanelViewProps {
  status: CardStatus;
  day?: TodayModel;
  /** Como em `AgendaTodayBody`. */
  pending: TodayPendingModel | null | undefined;
  canBook: boolean;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function AgendaTodayPanelView({ status, day, pending, canBook, labels, onRetry }: AgendaTodayPanelViewProps) {
  return (
    <CardFrame {...cardCopy("agenda_today", labels)} status={status} onRetry={onRetry}>
      {day && <AgendaTodayBody day={day} pending={pending} canBook={canBook} />}
    </CardFrame>
  );
}
