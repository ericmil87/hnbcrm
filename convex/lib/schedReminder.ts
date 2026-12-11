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
 *  - N HORAS ANTES (2..12): a primeira passada em que faltam <= N h manda (janela `[agora+N h−2 h, agora+N h]`, piso de 15 min de
 *    antecedência: uma passada perdida ainda é coberta pela seguinte); marcado DEPOIS do momento (início − N h) não recebe.
 *  - HORÁRIO DE SILÊNCIO: só se manda entre 08:00 e 21:00 locais (`isActiveHour`). A hora da véspera só aceita 08:00..20:00. Se o
 *    momento do "N horas antes" cai no silêncio (ex.: 07:00 com 4 h antes = 03:00), a ÚLTIMA passada ativa antes dele (a que
 *    termina antes das 21:00, `mode: "shift"`) manda; sem ela (job parado), o item grava `quiet_hours`.
 *  - Ligar um tipo (`dayBeforeFrom`/`hoursBeforeFrom`, só na transição desligado->ligado) nunca dispara retroativo: momento anterior
 *    à ligação = `before_activation`. Mudar a hora ou o número de horas não carimba nada.
 *  - UM lembrete por horário: se o OUTRO tipo já foi enviado, o "horas antes" só sai no DIA do atendimento (texto "hoje").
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
  /** Já foi enviado o lembrete do OUTRO tipo para o mesmo horário (e este não cai no dia do atendimento). */
  "already_reminded",
  /** O momento do lembrete cai fora de 08:00-21:00 e não há passada ativa antes do limite de antecedência. */
  "quiet_hours",
  /** O momento do lembrete já tinha passado quando o recurso (ou a configuração) foi ligado: nada retroativo. */
  "before_activation",
  /** Um aviso de mudança DESTE agendamento (remarcação, aprovação…) foi ENVIADO há menos de `RECENT_CHANGE_NOTICE_MS`: duas mensagens automáticas seguidas não. */
  "recent_change_notice",
  /** Interruptor único de emergência `AGENDA_CUSTOMER_MESSAGES_DISABLED`: toda mensagem automática da agenda ao cliente suspensa. */
  "globally_disabled",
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
  v.literal("already_reminded"),
  v.literal("quiet_hours"),
  v.literal("before_activation"),
  v.literal("recent_change_notice"),
  v.literal("globally_disabled"),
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
  already_reminded: "o cliente já recebeu o outro lembrete deste horário",
  quiet_hours: "o momento do lembrete cai fora do horário de envio (08:00 às 21:00)",
  before_activation: "o momento do lembrete já tinha passado quando o lembrete foi ligado",
  recent_change_notice: "o cliente acabou de receber o aviso de mudança deste horário",
  globally_disabled: "as mensagens automáticas da agenda estão suspensas temporariamente",
};

/** Aviso de mudança ENVIADO há menos disto barra o lembrete do mesmo agendamento (`recent_change_notice`). */
export const RECENT_CHANGE_NOTICE_MS = 3 * 3_600_000;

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
/** Teto de lembretes ENVIADOS por org por passada (a cadeia de continuação soma, em páginas de 100 em série). O resto fica para a passada seguinte; cortar gera `console.warn` com contagem e id da org. */
export const REMINDERS_PER_ORG_PER_PASS = 1000;
/** Páginas lidas por faixa por passada (5.000 linhas por estado; as linhas já lembradas são puladas por índice e NÃO contam nos 200 envios): a cadeia termina. */
export const REMINDER_MAX_PAGES_PER_SCAN = 50;
/** Itens lidos por página (mesmo tamanho da passada "sem desfecho"). */
export const REMINDER_SCAN_PAGE = 100;

/** Interruptor global de emergência (env do deployment). Nunca setar em org nenhuma: vale para todas. */
export function remindersDisabledByEnv(): boolean {
  const v = process.env.AGENDA_REMINDERS_DISABLED;
  return v === "true" || v === "1";
}

/** Janela de envio: [08:00, 21:00) locais. Fora dela nada sai (o "N horas antes" desloca para a última passada ativa). */
export const ACTIVE_HOURS_MIN = { from: 480, to: 1260 } as const;
/** Hora da véspera configurável só entre 08:00 e 20:00 (a tolerância de 6 h pode passar das 21:00: aí a passada não age). */
export const DAY_BEFORE_AT_LIMITS = { min: 480, max: 1200 } as const;

export function isActiveHour(ms: number, tz: string): boolean {
  const m = minutesOfDay(ms, tz);
  return m >= ACTIVE_HOURS_MIN.from && m < ACTIVE_HOURS_MIN.to;
}

export type ReminderWindow = { kind: ReminderKind; mode: "normal" | "shift"; from: number; to: number };

/**
 * Faixa de INÍCIO dos agendamentos que a passada de `now` deve lembrar, por tipo. Fora do horário de silêncio nada (lista
 * vazia). `from <= start <= to`. `shift` (só "horas antes"): a última passada ativa antes do silêncio cobre os horários cujo
 * momento cai entre ela e as 07:00 seguintes (de 07:00 em diante a primeira passada normal da manhã cobre). Faixas do "horas antes" vêm ANTES das da véspera (janela curta, não espera a véspera acabar).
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
  if (!isActiveHour(now, tz)) return out;
  const n = args.hoursBefore;
  if (n !== undefined) {
    out.push({ kind: "hours_before", mode: "normal", from: Math.max(now + HOURS_BEFORE_MIN_LEAD_MS, now + (n - 2) * HOUR_MS), to: now + n * HOUR_MS });
    if (!isActiveHour(now + HOUR_MS, tz)) {
      const nextActive = atLocalMinutes(addLocalDays(localDateOf(now, tz), 1), ACTIVE_HOURS_MIN.from, tz);
      out.push({ kind: "hours_before", mode: "shift", from: now + n * HOUR_MS + 1, to: nextActive + (n - 1) * HOUR_MS + Math.max(0, HOURS_BEFORE_MIN_LEAD_MS - (n - 2) * HOUR_MS) - 1 });
    }
  }
  if (args.dayBefore) {
    const mod = minutesOfDay(now, tz);
    if (mod >= args.dayBeforeAtMin && mod < args.dayBeforeAtMin + DAY_BEFORE_CATCHUP_MIN) {
      const tomorrow = dayBounds(addLocalDays(localDateOf(now, tz), 1), tz);
      const from = Math.max(tomorrow.start, now + DAY_BEFORE_MIN_LEAD_MS);
      if (from < tomorrow.end) out.push({ kind: "day_before", mode: "normal", from, to: tomorrow.end });
    }
  }
  return out;
}

/** A próxima passada horária já NÃO cobriria este agendamento? (falha passageira só vira linha de "não enviado" aqui) */
export function isLastChance(args: {
  kind: ReminderKind;
  mode: "normal" | "shift";
  now: number;
  startTime: number;
  tz: string;
  dayBeforeAtMin: number;
  hoursBefore: number | undefined;
}): boolean {
  const next = args.now + HOUR_MS;
  if (!isActiveHour(next, args.tz) || args.mode === "shift") return true;
  if (args.kind === "hours_before") return args.startTime < next + ((args.hoursBefore ?? 2) - 2) * HOUR_MS;
  return args.startTime - next < DAY_BEFORE_MIN_LEAD_MS || minutesOfDay(next, args.tz) >= args.dayBeforeAtMin + DAY_BEFORE_CATCHUP_MIN || localDateOf(next, args.tz) !== localDateOf(args.now, args.tz);
}

/**
 * PURA: o "N horas antes" desta passada pode sair? `normal` com o momento no silêncio só vale na manhã (07:00-08:00: a
 * passada deslocada da véspera cobre até 07:00); `shift` sempre vale. `moment` = início - N h.
 */
export function hoursBeforeTimingOk(args: { mode: "normal" | "shift"; moment: number; tz: string }): boolean {
  if (args.mode === "shift" || isActiveHour(args.moment, args.tz)) return true;
  const mm = minutesOfDay(args.moment, args.tz);
  return mm >= ACTIVE_HOURS_MIN.from - 60 && mm < ACTIVE_HOURS_MIN.from;
}

/**
 * PURA: o lembrete do OUTRO tipo já saiu para este horário e barra este? Só o "horas antes" no DIA do atendimento passa.
 */
export function otherReminderBlocks(args: { kind: ReminderKind; otherSent: boolean; now: number; startTime: number; tz: string }): boolean {
  if (!args.otherSent) return false;
  return !(args.kind === "hours_before" && localDateOf(args.now, args.tz) === localDateOf(args.startTime, args.tz));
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
 * Bloco 3: pergunta CANÔNICA do servidor no fim do lembrete quando a confirmação de presença por resposta está ligada. A resposta só
 * confirma se o lembrete enviado TERMINA com esta frase exata (e leva a marca `schedNotice.presencePrompt`).
 */
export const PRESENCE_PROMPT = "Para confirmar presença, responda SIM.";

/**
 * Simulação de 11/12: a pergunta de presença feita pela IA (tool `askPresenceConfirmation`) é do SERVIDOR, como a do cancelamento: serviço,
 * dia e hora do agendamento do lembrete e, no fim, a MESMA frase do lembrete (`PRESENCE_PROMPT`). Sai no lugar do texto do modelo e leva a
 * marca `schedPresenceAsk` (agendamento + início); só ela abre a confirmação do "sim" seguinte.
 */
export function presenceAskText(input: { serviceName: string; startTime: number; now: number; tz: string }): string {
  const svc = cleanName(input.serviceName, 60) || "atendimento";
  return `Só para confirmar: você vem no seu horário de ${svc}, ${formatSlotText(input.startTime, input.now, input.tz)}? ${PRESENCE_PROMPT}`;
}

/** Mensagem do servidor depois da confirmação (mesma regra de conteúdo do lembrete: serviço, dia, data e hora). */
export function buildPresenceConfirmedText(input: { serviceName: string; startTime: number; now: number; tz: string }): string {
  const svc = cleanName(input.serviceName, 60) || "atendimento";
  const dayDiff = localDateOf(input.startTime, input.tz) === localDateOf(input.now, input.tz) ? "hoje" : localDateOf(input.startTime, input.tz) === addLocalDays(localDateOf(input.now, input.tz), 1) ? "amanhã" : "";
  const when = formatSlotText(input.startTime, input.now, input.tz);
  return `Presença confirmada: ${svc} ${dayDiff ? `${dayDiff}, ${when}` : when}. Obrigado!`;
}

/**
 * Texto fixo do sistema. Convida à resposta sem prometer automação. Só serviço, dia, data e hora (como os avisos da agenda):
 * nunca profissional, sala, preço nem observação. `party` > 1 cita "N pessoas". `presencePrompt` (bloco 3) termina com
 * `PRESENCE_PROMPT`; ausente = o texto de sempre, byte a byte.
 */
export function buildReminderText(input: {
  kind: ReminderKind;
  firstName?: string;
  serviceName: string;
  startTime: number;
  partySize?: number;
  now: number;
  tz: string;
  presencePrompt?: boolean;
}): string {
  const svc = cleanName(input.serviceName, 60) || "atendimento";
  const name = cleanName(input.firstName ?? "", 30);
  const party = Math.max(1, Math.floor(input.partySize ?? 1));
  const what = party > 1 ? `${svc} para ${party} pessoas` : svc;
  const dayDiff = localDateOf(input.startTime, input.tz) === localDateOf(input.now, input.tz) ? "hoje" : localDateOf(input.startTime, input.tz) === addLocalDays(localDateOf(input.now, input.tz), 1) ? "amanhã" : "";
  const when = formatSlotText(input.startTime, input.now, input.tz);
  const lead = dayDiff ? `${dayDiff}, ${when}` : when;
  const base = `${name ? `Olá, ${name}!` : "Olá!"} Lembrete: ${what} ${lead}. Se precisar mudar ou cancelar, responda por aqui.`;
  return input.presencePrompt === true ? `${base} ${PRESENCE_PROMPT}` : base;
}
