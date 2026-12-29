import { Link } from "react-router";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ChevronRight } from "lucide-react";
import { EVENT_TYPE_LABELS } from "@/components/calendar/constants";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { useNow } from "@/hooks/useNow";
import { useOrgTimezoneOrNull } from "@/hooks/useOrgTimezone";
import { AGENDA_HREF } from "@/lib/agendaToday";
import { DEFAULT_ORG_TIMEZONE, shortDateLabel, zonedTimeLabel, zonedToday } from "@/lib/agendaZone";
import { eventHref, upcomingEvents, upcomingRange, type CalendarItem } from "@/lib/upcomingEvents";
import { api } from "../../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../../convex/lib/orgLabels";
import { statusOf } from "../data";

/** Linhas à vista; o resto está na Agenda. */
const VISIBLE = { M: 5, G: 8 };

/** Compromissos do calendário. As tarefas com prazo ficam de fora: têm cartão próprio. */
export function UpcomingEventsCard({ organizationId, memberId, canSeeTeam, size, labels }: CardProps) {
  const zone = useOrgTimezoneOrNull(organizationId);
  const tz = zone ?? DEFAULT_ORG_TIMEZONE;
  const clock = useNow();
  const result = useCardQuery(api.calendar.getEventsWithMeta, zone ? { organizationId, ...upcomingRange(clock, tz), includeTasks: false } : "skip");
  // Quem não gere vê só o que é seu, mesmo podendo abrir a agenda dos colegas.
  const only = canSeeTeam ? undefined : memberId;
  const items = result.data?.items as CalendarItem[] | undefined;
  return (
    <UpcomingEventsView
      status={statusOf(result)}
      events={items && upcomingEvents(items, clock, only)}
      truncated={result.data?.truncated ?? false}
      limit={size === "G" ? VISIBLE.G : VISIBLE.M}
      now={clock}
      timeZone={tz}
      labels={labels}
      onRetry={result.retry}
    />
  );
}

export interface UpcomingEventsViewProps {
  status: CardStatus;
  events?: readonly CalendarItem[];
  truncated: boolean;
  limit: number;
  now: number;
  timeZone: string;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function UpcomingEventsView({ status, events = [], truncated, limit, now, timeZone, labels, onRetry }: UpcomingEventsViewProps) {
  const today = zonedToday(now, timeZone);
  const dayOf = (event: CalendarItem) => {
    const day = zonedToday(event.startTime, timeZone);
    // Um evento de vários dias que começou antes ainda é de hoje.
    return day <= today ? t`Hoje` : shortDateLabel(day);
  };
  return (
    <CardFrame
      {...cardCopy("agenda_upcoming", labels)}
      status={status === "ready" && events.length === 0 && !truncated ? "empty" : status}
      emptyText={t`Nenhum compromisso nos próximos 7 dias. O que você marcar na Agenda aparece aqui.`}
      truncated={truncated}
      truncatedText={t`A agenda é longa e só parte dela cabe aqui.`}
      onRetry={onRetry}
    >
      <ul className="divide-y divide-border">
        {events.slice(0, limit).map((event) => (
          <li key={event._id}>
            <Link
              to={eventHref(event, timeZone)}
              className="-mx-2 flex min-h-[52px] items-center gap-3 rounded-field px-2 py-1.5 hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span className="w-20 shrink-0 text-xs text-text-secondary tabular-nums">
                <span className="block font-semibold text-text-primary">{dayOf(event)}</span>
                {event.allDay ? <Trans>Dia inteiro</Trans> : zonedTimeLabel(event.startTime, timeZone)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-text-primary">{event.title}</span>
                <span className="block truncate text-xs text-text-muted">
                  {[EVENT_TYPE_LABELS[event.eventType], event.lead?.title, event.assignee?.name].filter(Boolean).join(" · ")}
                </span>
              </span>
              <ChevronRight size={18} className="shrink-0 text-text-muted" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
      <Link
        to={AGENDA_HREF}
        className="mt-1 inline-flex min-h-11 items-center gap-1 rounded-field text-sm font-medium text-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <Trans>Abrir a agenda</Trans>
        <ChevronRight size={16} aria-hidden="true" />
      </Link>
    </CardFrame>
  );
}
