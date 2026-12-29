import { CalendarClock, CalendarPlus } from "lucide-react";
import { Link } from "react-router";
import { AppointmentStatusChip } from "@/components/agenda/AppointmentStatusChip";
import { Card } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { fillVocab } from "@/lib/agendaCopy";
import {
  AGENDA_DAY_HREF,
  AGENDA_HREF,
  NEW_BOOKING_HREF,
  PENDING_HREF,
  TODAY_COPY,
  appointmentHref,
  type TodayModel,
  type TodayPendingModel,
} from "@/lib/agendaToday";
import { cn } from "@/lib/utils";

const t = TODAY_COPY;

const linkClass = cn(
  "inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-medium",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-base"
);

export interface AgendaTodayCardViewProps {
  /** `null` = o dia ainda carrega. */
  day: TodayModel | null;
  /** `null` = as pendências ainda carregam; `undefined` = a leitura falhou, e a linha some em vez de dizer "sem". */
  pending: TodayPendingModel | null | undefined;
  /** `agenda:edit`: mostra o atalho "Marcar horário". */
  canBook: boolean;
}

/**
 * Cartão "Agenda de hoje" do Painel: próximos horários (hora, serviço, cliente, status), contagem de
 * pendências com link para a fila e atalho "Marcar horário". Apresentacional; o contêiner
 * (`AgendaTodayCard`) lê `listAgendaDay` e `listPending`.
 */
export function AgendaTodayCardView({ day, pending, canBook }: AgendaTodayCardViewProps) {
  return (
    <Card role="region" aria-label={t.title}>
      <div className="mb-3 flex items-center gap-2">
        <CalendarClock size={18} className="text-brand-500" aria-hidden="true" />
        <h2 className="text-lg font-semibold text-text-primary">{t.title}</h2>
      </div>
      <AgendaTodayBody day={day} pending={pending} canBook={canBook} />
    </Card>
  );
}

/** O miolo do cartão, sem moldura nem título: também do cartão do Painel em três camadas. */
export function AgendaTodayBody({ day, pending, canBook }: AgendaTodayCardViewProps) {
  return (
    <>
      {day === null ? (
        <div role="status" aria-label={t.loading} className="space-y-2">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : day.capped && day.rows.length === 0 ? (
        <div className="py-2">
          <p className="text-sm font-medium text-text-primary">{t.more}</p>
          <p className="text-sm text-text-muted">{t.moreHint}</p>
        </div>
      ) : day.total === 0 ? (
        <div className="py-2">
          <p className="text-sm font-medium text-text-primary">{t.empty}</p>
          <p className="text-sm text-text-muted">{t.emptyHint}</p>
        </div>
      ) : day.upcoming === 0 ? (
        <div className="py-2">
          <p className="text-sm font-medium text-text-primary">{t.allDone}</p>
          <p className="text-sm text-text-muted">{t.allDoneHint}</p>
        </div>
      ) : (
        <ul className="divide-y divide-border-subtle" aria-label={t.title}>
          {day.rows.map((r) => (
            <li key={`today:${r.id}`}>
              <Link to={appointmentHref(r.id)} className="flex min-h-11 items-center gap-3 rounded-field py-2 hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                <span className="w-12 shrink-0 text-sm font-semibold tabular-nums text-text-primary">{r.time}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-text-primary">{r.client ?? r.service}</span>
                  {r.client && <span className="block truncate text-caption text-text-secondary">{r.service}</span>}
                </span>
                <AppointmentStatusChip status={r.status} expired={r.expired} className="shrink-0" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {day !== null && day.capped && day.rows.length > 0 && <p className="mt-2 text-sm text-text-muted">{t.more}</p>}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-border-subtle pt-3">
        {pending === undefined ? <span /> : <PendingLine pending={pending} />}
        <div className="flex flex-wrap items-center gap-1">
          {day !== null && day.hidden > 0 && (
            <Link to={AGENDA_DAY_HREF} className={cn(linkClass, "text-brand-600 hover:bg-surface-sunken")}>
              {fillVocab(t.seeAllCount, { n: day.upcoming })}
            </Link>
          )}
          {day !== null && day.hidden === 0 && (day.total > 0 || day.capped) && (
            <Link to={AGENDA_HREF} className={cn(linkClass, "text-brand-600 hover:bg-surface-sunken")}>
              {t.openAgenda}
            </Link>
          )}
          {canBook && (
            <Link to={NEW_BOOKING_HREF} className={cn(linkClass, "bg-brand-600 text-white hover:bg-brand-700")}>
              <CalendarPlus size={16} aria-hidden="true" />
              {t.book}
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

function PendingLine({ pending }: { pending: TodayPendingModel | null }) {
  if (pending === null) return <Skeleton className="h-5 w-40" />;
  if (pending.total === 0) return <p className="text-sm text-text-muted">{t.pendingNone}</p>;
  return (
    <Link to={PENDING_HREF} aria-label={`${t.pendingLabel}: ${pending.parts.join(" · ")} ${t.pendingLink}`} className={cn(linkClass, "min-w-0 justify-start px-0 text-semantic-warning hover:underline")}>
      <span className="truncate">{pending.parts.join(" · ")}</span>
      <span className="shrink-0 font-semibold">{t.pendingLink}</span>
    </Link>
  );
}
