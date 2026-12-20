import { orderWeekdayLabels } from "@/lib/agendaDates";
import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";

// Tipos de evento aceitos pelo backend (espelha o validator de convex/calendar).
// Existe como união (e não `string`) para o filtro não conseguir mandar um valor
// que a query recusa.
export type CalendarEventType =
  | "call"
  | "meeting"
  | "follow_up"
  | "demo"
  | "task"
  | "reminder"
  | "other";

export const EVENT_TYPE_COLORS: Record<string, { bg: string; border: string; text: string }> = {
  call: { bg: "bg-blue-500/20", border: "border-blue-500", text: "text-blue-400 light-theme:text-blue-700" },
  meeting: { bg: "bg-ai-500/20", border: "border-ai-500", text: "text-ai-400" },
  follow_up: { bg: "bg-amber-500/20", border: "border-amber-500", text: "text-amber-400 light-theme:text-amber-700" },
  demo: { bg: "bg-emerald-500/20", border: "border-emerald-500", text: "text-emerald-400 light-theme:text-emerald-700" },
  task: { bg: "bg-brand-500/20", border: "border-brand-500", text: "text-brand-400" },
  reminder: { bg: "bg-rose-500/20", border: "border-rose-500", text: "text-rose-400 light-theme:text-rose-700" },
  other: { bg: "bg-zinc-500/20", border: "border-zinc-500", text: "text-zinc-400 light-theme:text-zinc-700" },
};

export const EVENT_TYPE_LABELS: Record<string, string> = defineCopy(() => ({
  call: t`Ligação`,
  meeting: t`Reunião`,
  follow_up: t`Follow-up`,
  demo: t`Demo`,
  task: t`Tarefa`,
  reminder: t`Lembrete`,
  other: t`Outro`,
}));

// Ordem em que o filtro lista os tipos. Existe porque Object.keys() devolve
// string[] e perderia a união.
export const EVENT_TYPES: CalendarEventType[] = [
  "call",
  "meeting",
  "follow_up",
  "demo",
  "task",
  "reminder",
  "other",
];

export const EVENT_STATUS_LABELS: Record<string, string> = defineCopy(() => ({
  scheduled: t`Agendado`,
  completed: t`Concluído`,
  cancelled: t`Cancelado`,
}));

export const RECURRENCE_OPTIONS = defineCopy(() => [
  { value: "none", label: t`Nenhuma` },
  { value: "daily", label: t`Diária` },
  { value: "weekly", label: t`Semanal` },
  { value: "biweekly", label: t`Quinzenal` },
  { value: "monthly", label: t`Mensal` },
]);

// Indexados por `Date.getDay()` (0 = domingo). Para cabeçalho de grade use
// WEEKDAYS_SHORT_ORDERED, que segue WEEK_STARTS_ON (mesma fonte da grade).
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
export const WEEKDAYS_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sab"];
export const WEEKDAYS_SHORT_ORDERED = orderWeekdayLabels(WEEKDAYS_SHORT);
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (formatação)
export const WEEKDAYS_LONG = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

/* eslint-disable lingui/no-unlocalized-strings -- i18n: revisar (formatação) */
export const MONTHS_LONG = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
];
/* eslint-enable lingui/no-unlocalized-strings */

export const HOUR_HEIGHT_PX = 60;
