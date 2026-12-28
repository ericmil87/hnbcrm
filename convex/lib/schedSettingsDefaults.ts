/**
 * Agenda v2: padrões de `schedSettings`. O doc é opcional (ligar o módulo não exige criá-lo): quem
 * lê a configuração SEMPRE passa por `resolveSchedSettings`, que preenche o que estiver ausente.
 * Puro (sem imports de servidor), serve também ao front.
 */
import type { Doc, Id } from "../_generated/dataModel";
import {
  DEFAULT_GRID_MIN,
  DEFAULT_MAX_ADVANCE_DAYS,
  DEFAULT_MIN_NOTICE_MIN,
  APPROVAL_HOLD_HOURS_LIMITS,
  DEPOSIT_HOLD_MIN_LIMITS,
  DEFAULT_OUTCOME_GRACE_MIN,
  DEFAULT_OUTCOME_NOTICE_HOUR,
  OUTCOME_GRACE_MIN_LIMITS,
} from "./schedConstants";
import { type ResolvedCustomerNotices, resolveCustomerNotices } from "./schedCustomerNotice";

export type SchedSmartMode = "off" | "rank" | "restrict";
export type SchedAiBookMode = "off" | "propose" | "auto";
/** `handoff` = a IA repassa; `auto` = a IA cancela SOZINHA depois da confirmação explícita do cliente (duas fases; exige o aceite `autoAck`). */
export type SchedAiCancelMode = "handoff" | "auto";
export type SchedHumanConfirmMode = "auto" | "suggest" | "off";

export type SchedSmartWeights = {
  adjacency: number;
  deadGap: number;
  openNewResource: number;
  earlyFirst: number;
  balance: number;
  preference: number;
};

export const DEFAULT_SMART_WEIGHTS: SchedSmartWeights = {
  adjacency: 40,
  deadGap: 50,
  openNewResource: 20,
  earlyFirst: 10,
  balance: 0,
  preference: 30,
};

export const DEFAULT_MIN_OFFER = 3;
export const DEFAULT_MAX_AI_BOOKINGS_PER_CONTACT_PER_DAY = 2;
/**
 * Teto do que a IA marca SOZINHA por org no dia LOCAL (`ai.maxAiBookingsPerOrgPerDay`; conta `schedAppointments.aiAutoBooked`).
 * Acima dele a marcação NÃO é recusada: nasce `pending_approval` (a equipe aprova). `0` = sem teto. Faixa aceita: 0..200
 * (a leitura da porta tem teto duro `AI_DAILY_CAP_SCAN_MAX` = 2 × o maior teto; ver `schedConstants.ts`).
 */
export const DEFAULT_MAX_AI_BOOKINGS_PER_ORG_PER_DAY = 20;
export const MAX_AI_BOOKINGS_PER_ORG_PER_DAY_LIMIT = 200;
/** Antecedência mínima (h) para a IA cancelar sozinha (`ai.cancelMinNoticeHours`); dentro dela, repasse. `0` = sem mínimo. */
export const DEFAULT_AI_CANCEL_MIN_NOTICE_HOURS = 24;
export const AI_CANCEL_MIN_NOTICE_HOURS_LIMIT = 720;
export const DEFAULT_REMINDER_DAY_BEFORE_AT_MIN = 600; // 10:00 locais
/** "N horas antes": 2..12 (mais que isso colide com a véspera; menos de 2 h deixaria horários sem cobertura na passada horária). */
export const REMINDER_HOURS_BEFORE_LIMITS = { min: 2, max: 12 } as const;
/** Hora da véspera: 08:00..20:00 (horário de silêncio fora de 08:00-21:00). */
export const REMINDER_DAY_BEFORE_AT_LIMITS = { min: 480, max: 1200 } as const;

export type ResolvedDeposit = { holdMin: number; remindMin: number | undefined; trustClientWord: boolean; from: number };

export type ResolvedSchedSettings = {
  gridMinutes: number;
  minNoticeMin: number;
  maxAdvanceDays: number;
  smart: {
    mode: SchedSmartMode;
    weights: SchedSmartWeights;
    /** `undefined` = menor serviço ativo (quem calcula conhece os serviços). */
    minUsefulGapMin: number | undefined;
    minOffer: number;
  };
  ai: {
    consult: boolean;
    book: SchedAiBookMode;
    reschedule: SchedAiBookMode;
    cancel: SchedAiCancelMode;
    firstVisitNeedsApproval: boolean;
    maxAiBookingsPerContactPerDay: number;
    /** Teto do que a IA marca SOZINHA por org no dia local; `0` = sem teto. Acima dele, `pending_approval`. */
    maxAiBookingsPerOrgPerDay: number;
    /** Aceite do "marca sozinha" (auditado); sem ele `book:"auto"` não vale. */
    autoAck: { by: Id<"teamMembers">; at: number } | undefined;
    /** Juiz de afirmação (D3, segunda camada do guard): ausente = ligado. */
    claimJudge: boolean;
    /**
     * B3: tools de remarcar/cancelar/desistir do Atendente. Ausente = DESLIGADO: a IA repassa como antes, mesmo com `reschedule`/`cancel`
     * gravados (o padrão `reschedule: "propose"` já estava resolvido em toda org e não pode ligar nada sozinho no deploy).
     */
    changeToolsEnabled: boolean;
    /** B3: antecedência mínima (h) para a IA cancelar sozinha; `0` = sem mínimo. */
    cancelMinNoticeHours: number;
  };
  humanConfirm: { mode: SchedHumanConfirmMode; defaultServiceId: Id<"schedServices"> | undefined };
  funnel: {
    onScheduledStageId: Id<"stages"> | undefined;
    onCompletedStageId: Id<"stages"> | undefined;
    onNoShowStageId: Id<"stages"> | undefined;
  };
  reminders: {
    /** Liga SÓ com o aceite (`ack`) gravado na tela; desligar depois mantém o aceite. */
    enabled: boolean;
    ack: { by: Id<"teamMembers">; at: number } | undefined;
    /** Quando cada tipo passou de desligado a ligado: o momento que já tinha passado antes disso nunca dispara (sem retroativo). Mudar só a hora/horas não carimba. */
    dayBeforeFrom: number | undefined;
    hoursBeforeFrom: number | undefined;
    /** Lembrete da véspera (independente do "N horas antes"). */
    dayBefore: boolean;
    dayBeforeAtMin: number;
    /** `undefined` = lembrete H-N desligado. */
    hoursBefore: number | undefined;
    mentionService: boolean;
    template: string | undefined;
    /**
     * Bloco 3: o cliente confirma presença respondendo SIM ao lembrete. Já EFETIVO: `true` só com o lembrete ligado (`enabled`) e o campo
     * gravado `true` (ausente = desligado). Só a operação liga (`opsSchedPresenceConfirm`).
     */
    confirmByReply: boolean;
  };
  /** Pendência "sem desfecho" (A4). */
  outcome: { graceMin: number; noticeHour: number };
  /** Aviso ao cliente quando a equipe muda o horário (item 8): só liga com o aceite gravado (`ack`). */
  customerNotices: ResolvedCustomerNotices;
  /**
   * Pedido sem resposta: `holdHours` `undefined` = sem prazo (só vence quando o horário passa). `holdFrom` = quando o prazo
   * foi LIGADO (transição desligado->ligado): o prazo conta de `max(pedido, holdFrom)`, nada vence em massa ao ligar.
   */
  approval: { holdHours: number | undefined; holdFrom: number | undefined; /** Quem recebe os pedidos; `undefined` = todos com `agenda: edit`. */ notifyMemberIds: Id<"teamMembers">[] | undefined };
  /** Prazo do sinal (pedido da IA com pessoa nova). `undefined` = desligado. Pedido criado antes de `from` nunca vence por isto. */
  deposit: ResolvedDeposit | undefined;
  /** Marcação rápida a partir do horário vazio da grade. */
  quickBooking: boolean;
  templateKey: string | undefined;
};

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** Doc ausente (`null`/`undefined`) = todos os padrões. */
export function resolveSchedSettings(
  doc: Doc<"schedSettings"> | null | undefined,
): ResolvedSchedSettings {
  const smart = doc?.smart;
  const ai = doc?.ai;
  const hc = doc?.humanConfirm;
  const fn = doc?.funnel;
  const rem = doc?.reminders;
  return {
    gridMinutes: doc?.gridMinutes ?? DEFAULT_GRID_MIN,
    minNoticeMin: doc?.minNoticeMin ?? DEFAULT_MIN_NOTICE_MIN,
    maxAdvanceDays: doc?.maxAdvanceDays ?? DEFAULT_MAX_ADVANCE_DAYS,
    smart: {
      mode: smart?.mode ?? "rank",
      weights: smart?.weights ?? DEFAULT_SMART_WEIGHTS,
      minUsefulGapMin: smart?.minUsefulGapMin,
      minOffer: smart?.minOffer ?? DEFAULT_MIN_OFFER,
    },
    ai: {
      consult: ai?.consult ?? true,
      book: ai?.book ?? "propose",
      reschedule: ai?.reschedule ?? "propose",
      cancel: ai?.cancel ?? "handoff",
      firstVisitNeedsApproval: ai?.firstVisitNeedsApproval ?? true,
      maxAiBookingsPerContactPerDay:
        ai?.maxAiBookingsPerContactPerDay ?? DEFAULT_MAX_AI_BOOKINGS_PER_CONTACT_PER_DAY,
      maxAiBookingsPerOrgPerDay: clampInt(
        ai?.maxAiBookingsPerOrgPerDay,
        0,
        MAX_AI_BOOKINGS_PER_ORG_PER_DAY_LIMIT,
        DEFAULT_MAX_AI_BOOKINGS_PER_ORG_PER_DAY,
      ),
      autoAck: ai?.autoAck,
      claimJudge: ai?.claimJudge ?? true,
      changeToolsEnabled: ai?.changeToolsEnabled ?? false,
      cancelMinNoticeHours: clampInt(ai?.cancelMinNoticeHours, 0, AI_CANCEL_MIN_NOTICE_HOURS_LIMIT, DEFAULT_AI_CANCEL_MIN_NOTICE_HOURS),
    },
    humanConfirm: { mode: hc?.mode ?? "suggest", defaultServiceId: hc?.defaultServiceId },
    funnel: {
      onScheduledStageId: fn?.onScheduledStageId,
      onCompletedStageId: fn?.onCompletedStageId,
      onNoShowStageId: fn?.onNoShowStageId,
    },
    reminders: {
      enabled: rem?.ack !== undefined && rem.enabled === true,
      ack: rem?.ack,
      dayBeforeFrom: rem?.dayBeforeFrom ?? rem?.ack?.at,
      hoursBeforeFrom: rem?.hoursBeforeFrom ?? rem?.ack?.at,
      dayBefore: rem?.dayBefore ?? true,
      dayBeforeAtMin: clampInt(rem?.dayBeforeAtMin, REMINDER_DAY_BEFORE_AT_LIMITS.min, REMINDER_DAY_BEFORE_AT_LIMITS.max, DEFAULT_REMINDER_DAY_BEFORE_AT_MIN),
      hoursBefore:
        rem?.hoursBefore === undefined || !Number.isFinite(rem.hoursBefore)
          ? undefined
          : clampInt(rem.hoursBefore, REMINDER_HOURS_BEFORE_LIMITS.min, REMINDER_HOURS_BEFORE_LIMITS.max, REMINDER_HOURS_BEFORE_LIMITS.min),
      mentionService: rem?.mentionService ?? false,
      template: rem?.template,
      confirmByReply: rem?.ack !== undefined && rem.enabled === true && rem.confirmByReply === true,
    },
    outcome: {
      graceMin: clampInt(doc?.outcome?.graceMin, OUTCOME_GRACE_MIN_LIMITS.min, OUTCOME_GRACE_MIN_LIMITS.max, DEFAULT_OUTCOME_GRACE_MIN),
      noticeHour: clampInt(doc?.outcome?.noticeHour, 0, 23, DEFAULT_OUTCOME_NOTICE_HOUR),
    },
    customerNotices: resolveCustomerNotices(doc?.customerNotices),
    approval: { holdHours: resolveHoldHours(doc?.approval?.holdHours), holdFrom: doc?.approval?.holdFrom, notifyMemberIds: doc?.approval?.notifyMemberIds?.length ? doc.approval.notifyMemberIds : undefined },
    deposit: resolveDeposit(doc?.deposit),
    quickBooking: doc?.quickBooking === true,
    templateKey: doc?.templateKey,
  };
}

/** Ausente, 0, negativo ou não numérico = sem prazo; o resto é limitado a 1..168. */
export function resolveHoldHours(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value < APPROVAL_HOLD_HOURS_LIMITS.min) return undefined;
  return clampInt(value, APPROVAL_HOLD_HOURS_LIMITS.min, APPROVAL_HOLD_HOURS_LIMITS.max, APPROVAL_HOLD_HOURS_LIMITS.min);
}

/** Prazo do sinal efetivo; valor ausente ou fora da faixa = desligado. Lembrete que não cabe antes do prazo = sem lembrete. */
export function resolveDeposit(doc: { holdMin?: number; remindMin?: number; trustClientWord?: boolean; from?: number } | undefined): ResolvedDeposit | undefined {
  const holdMin = doc?.holdMin;
  if (holdMin === undefined || !Number.isInteger(holdMin) || holdMin < DEPOSIT_HOLD_MIN_LIMITS.min || holdMin > DEPOSIT_HOLD_MIN_LIMITS.max) return undefined;
  const remind = doc?.remindMin;
  return {
    holdMin,
    remindMin: remind !== undefined && Number.isInteger(remind) && remind >= 1 && remind < holdMin ? remind : undefined,
    trustClientWord: doc?.trustClientWord === true,
    from: doc?.from ?? 0,
  };
}
