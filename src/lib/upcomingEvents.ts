/** Cartão "Próximos compromissos" do Painel: quais eventos do calendário entram e em que ordem. Puro. */
import { addLocalDays, zonedDayBounds, zonedToday } from "./agendaZone";

export const UPCOMING_DAYS = 7;

/** Os campos usados de `calendar.getEventsWithMeta` (o servidor devolve o evento inteiro). */
export interface CalendarItem {
  _id: string;
  title: string;
  startTime: number;
  endTime: number;
  allDay: boolean;
  status: string;
  eventType: string;
  location?: string;
  assignedTo?: string;
  attendees?: string[];
  createdBy?: string;
  assignee?: { name: string } | null;
  lead?: { title: string } | null;
}

/** De hoje ao fim do 7º dia, no fuso da conta. Só muda à meia-noite: a leitura não se refaz a cada minuto. */
export function upcomingRange(now: number, tz: string): { startDate: number; endDate: number } {
  const today = zonedToday(now, tz);
  return { startDate: zonedDayBounds(today, tz).start, endDate: zonedDayBounds(addLocalDays(today, UPCOMING_DAYS - 1), tz).end - 1 };
}

/** É da pessoa: responsável, convidada, ou criou e ninguém assumiu. */
export function isMine(event: CalendarItem, memberId: string): boolean {
  if (event.assignedTo === memberId || (event.attendees ?? []).includes(memberId)) return true;
  return event.assignedTo === undefined && event.createdBy === memberId;
}

/** Marcados e ainda não encerrados, do mais próximo ao mais distante. `memberId` = só os da pessoa. */
export function upcomingEvents(items: readonly CalendarItem[], now: number, memberId?: string): CalendarItem[] {
  return items
    .filter((e) => e.status === "scheduled" && (e.allDay || e.endTime > now) && (memberId === undefined || isMine(e, memberId)))
    .sort((a, b) => a.startTime - b.startTime);
}

/** O evento aberto na Agenda, no dia dele. */
export const eventHref = (event: Pick<CalendarItem, "_id" | "startTime">, tz: string): string =>
  `/app/calendario?date=${zonedToday(event.startTime, tz)}&event=${event._id}`;
