/**
 * Agenda v2 — lembrete ao CLIENTE antes do horário (melhorias B2, item 9). PURO (sem ctx): tipos, motivos de não envio
 * (lista fechada própria), janelas pelo FUSO DA ORG e o texto fixo do sistema.
 *
 * Quem usa: `lib/schedReminderOps.ts` (decisão e envio idempotente), `schedulingReminders.ts` (passada horária, consulta da
 * linha do tempo, prévia) e o front (rótulos).
 *
 * Regras de janela (passada HORÁRIA; "hora local" = a do fuso da org, dia civil local):
 *  - VÉSPERA: a passada cuja hora local é >= `dayBeforeAtMin` olha os agendamentos do dia civil local SEGUINTE. Uma passada
 *    perdida se recupera nas seguintes, até `DAY_BEFORE_CATCHUP_MIN` (6 h) depois da hora configurada; passado esse limite,
 *    ou com menos de `DAY_BEFORE_MIN_LEAD_MS` (3 h) para o início, NÃO manda (o cliente receberia o "amanhã" tarde demais).
 *    Agendamento marcado DEPOIS da hora do lembrete da véspera (ou para o mesmo dia) não recebe o da véspera: acabou de ser
 *    combinado; o "N horas antes" cobre. Dia civil = `dayBounds` (horário de verão e fusos fora do Brasil sem conta de 24 h).
 *  - N HORAS ANTES (2..48): a primeira passada em que faltam <= N h manda, desde que falte mais de `HOURS_BEFORE_MIN_LEAD_MS`
 *    (15 min); marcado DEPOIS do momento (início − N h) não recebe.
 */
import { v } from "convex/values";
import { formatSlotText } from "./schedAttendantTools";
import { addLocalDays, atLocalMinutes, dayBounds, localDateOf, minutesOfDay } from "./schedTime";

export const REMINDER_KINDS = ["day_before", "hours_before"] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];
export const reminderKindValidator = v.union(v.literal("day_before"), v.literal("hours_before"));

/** Por que o lembrete NÃO saiu (código curto; nunca texto). Novo motivo = rótulo + teste. */
export const REMINDER_SKIP_REASONS = [
  "no_contact",
  "not_a_client",
  "no_conversation",
  "group_conversation",
  "channel_unsupported",
  "channel_disconnected",
  "outside_24h_window",
  "opted_out",
  "not_on_whatsapp",
  "plan_readonly",
  "no_channel_identity",
  /** API oficial do WhatsApp, Instagram e Messenger: o lembrete só sai pelo WhatsApp conectado por QR code nesta rodada. */
  "official_api_not_supported",
  "booked_after_reminder_time",
] as const;
export type ReminderSkipReason = (typeof REMINDER_SKIP_REASONS)[number];
export const reminderSkipReasonValidator = v.union(
  v.literal("no_contact"),
  v.literal("not_a_client"),
  v.literal("no_conversation"),
  v.literal("group_conversation"),
  v.literal("channel_unsupported"),
  v.literal("channel_disconnected"),
  v.literal("outside_24h_window"),
  v.literal("opted_out"),
  v.literal("not_on_whatsapp"),
  v.literal("plan_readonly"),
  v.literal("no_channel_identity"),
  v.literal("official_api_not_supported"),
  v.literal("booked_after_reminder_time"),
);

export const REMINDER_REASON_LABEL: Record<ReminderSkipReason, string> = {
  no_contact: "o agendamento não tem contato",
  not_a_client: "o contato está marcado como não cliente",
  no_conversation: "não há conversa com o contato",
  group_conversation: "a conversa do agendamento é um grupo",
  channel_unsupported: "o canal da conversa não envia mensagens",
  channel_disconnected: "o canal da conversa está desconectado",
  outside_24h_window: "a janela de 24 horas da conversa está fechada",
  opted_out: "o contato pediu para não receber mensagens",
  not_on_whatsapp: "o número do contato não está no WhatsApp",
  plan_readonly: "a conta está em modo leitura",
  no_channel_identity: "o contato não tem identificação neste canal",
  official_api_not_supported: "o lembrete só sai pelo WhatsApp conectado por QR code, não pela API oficial, Instagram ou Messenger",
  booked_after_reminder_time: "o horário foi marcado depois do momento do lembrete",
};

/** Motivos que expõem algo do CONTATO: quem só vê a própria agenda recebe um "não enviado" genérico. */
export const REMINDER_CONTACT_DETAIL_REASONS: ReadonlySet<ReminderSkipReason> = new Set(["not_a_client", "opted_out", "not_on_whatsapp", "no_channel_identity"]);

/** Falhas que podem passar sozinhas (reconectar, voltar do modo leitura): só viram linha na ÚLTIMA chance da janela. */
export const REMINDER_RETRYABLE_REASONS: ReadonlySet<ReminderSkipReason> = new Set(["channel_disconnected", "plan_readonly"]);

export const REMINDER_KIND_LABEL: Record<ReminderKind, string> = {
  day_before: "lembrete da véspera",
  hours_before: "lembrete antes do horário",
};

const HOUR_MS = 60 * 60 * 1000;
const MIN_MS = 60 * 1000;
export const DAY_BEFORE_CATCHUP_MIN = 360;
export const DAY_BEFORE_MIN_LEAD_MS = 3 * HOUR_MS;
export const HOURS_BEFORE_MIN_LEAD_MS = 15 * MIN_MS;
/** Teto de lembretes ENVIADOS por org por passada (a cadeia de continuação soma). O resto fica para a passada seguinte. */
export const REMINDERS_PER_ORG_PER_PASS = 200;
/** Itens lidos por página (mesmo tamanho da passada "sem desfecho"). */
export const REMINDER_SCAN_PAGE = 100;

/** Interruptor global de emergência (env do deployment). Nunca setar em org nenhuma: vale para todas. */
export function remindersDisabledByEnv(): boolean {
  const v = process.env.AGENDA_REMINDERS_DISABLED;
  return v === "true" || v === "1";
}

export type ReminderWindow = { kind: ReminderKind; from: number; to: number; };

/**
 * Faixa de INÍCIO dos agendamentos que a passada de `now` deve lembrar, por tipo. `from <= start < to` (véspera) e
 * `from <= start <= to` (horas antes; `to` inclusivo não muda a cobertura, só evita um buraco de 1 ms).
 */
export function reminderWindows(args: {
  now: number;
  tz: string;
  dayBefore: boolean;
  dayBeforeAtMin: number;
  hoursBefore: number | undefined;
}): ReminderWindow[] {
  const { now, tz } = args;
  const out: ReminderWindow[] = [];
  if (args.dayBefore) {
    const mod = minutesOfDay(now, tz);
    if (mod >= args.dayBeforeAtMin && mod < args.dayBeforeAtMin + DAY_BEFORE_CATCHUP_MIN) {
      const tomorrow = dayBounds(addLocalDays(localDateOf(now, tz), 1), tz);
      const from = Math.max(tomorrow.start, now + DAY_BEFORE_MIN_LEAD_MS);
      if (from < tomorrow.end) {
        out.push({
          kind: "day_before",
          from,
          to: tomorrow.end,
        });
      }
    }
  }
  if (args.hoursBefore !== undefined) {
    out.push({
      kind: "hours_before",
      from: now + HOURS_BEFORE_MIN_LEAD_MS,
      to: now + args.hoursBefore * HOUR_MS
    });
  }
  return out;
}

/** A próxima passada horária já NÃO cobriria este agendamento? (falha passageira só vira linha de "não enviado" aqui) */
export function isLastChance(args: { kind: ReminderKind; now: number; startTime: number; tz: string; dayBeforeAtMin: number }): boolean {
  const next = args.now + HOUR_MS;
  if (args.kind === "hours_before") return args.startTime - next < HOURS_BEFORE_MIN_LEAD_MS;
  return args.startTime - next < DAY_BEFORE_MIN_LEAD_MS || minutesOfDay(next, args.tz) >= args.dayBeforeAtMin + DAY_BEFORE_CATCHUP_MIN || localDateOf(next, args.tz) !== localDateOf(args.now, args.tz);
}

/** O momento do lembrete de `startTime`: o agendamento marcado depois dele não recebe aquele lembrete. */
export function reminderMoment(args: { kind: ReminderKind; startTime: number; tz: string; dayBeforeAtMin: number; hoursBefore: number | undefined }): number {
  if (args.kind === "hours_before") return args.startTime - (args.hoursBefore ?? 0) * HOUR_MS;
  return atLocalMinutes(addLocalDays(localDateOf(args.startTime, args.tz), -1), args.dayBeforeAtMin, args.tz);
}

/** UM lembrete de cada tipo por agendamento (grupo: UM por grupo e horário, para o titular). */
export function reminderDedupeKey(args: { appointmentId: string; partyKey?: string; startTime: number; kind: ReminderKind }): string {
  const who = args.partyKey ? `p:${args.partyKey}:${args.startTime}` : `a:${args.appointmentId}`;
  return `${who}:${args.kind}`;
}

function cleanName(name: string, max: number): string {
  const one = name.replace(/[\u0000-\u001f\u007f*_~`]/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * Texto fixo do sistema. Convida à resposta sem prometer automação. Só serviço, dia, data e hora (como os avisos da agenda):
 * nunca profissional, sala, preço nem observação. `party` > 1 cita "N pessoas".
 */
export function buildReminderText(input: {
  kind: ReminderKind;
  firstName?: string;
  serviceName: string;
  startTime: number;
  partySize?: number;
  now: number;
  tz: string;
}): string {
  const svc = cleanName(input.serviceName, 60) || "atendimento";
  const name = cleanName(input.firstName ?? "", 30);
  const party = Math.max(1, Math.floor(input.partySize ?? 1));
  const what = party > 1 ? `${svc} para ${party} pessoas` : svc;
  const dayDiff = localDateOf(input.startTime, input.tz) === localDateOf(input.now, input.tz) ? "hoje" : localDateOf(input.startTime, input.tz) === addLocalDays(localDateOf(input.now, input.tz), 1) ? "amanhã" : "";
  const when = formatSlotText(input.startTime, input.now, input.tz);
  const lead = dayDiff ? `${dayDiff}, ${when}` : when;
  return `${name ? `Olá, ${name}!` : "Olá!"} Lembrete: ${what} ${lead}. Se precisar mudar ou cancelar, responda por aqui.`;
}
