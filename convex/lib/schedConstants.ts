/**
 * Agenda v2 (módulo `scheduling`): constantes únicas do motor. Puro, sem imports de servidor.
 * Docs: docs/architecture/agenda.md.
 */

/** Teto fixo (min) de duração + folgas de um agendamento: janela `L` da busca por sobreposição. */
export const MAX_BLOCK_MIN = 480;
export const MAX_RESOURCES_PER_ORG = 100;
export const MAX_SERVICES_PER_ORG = 100;
/** Janela máxima de uma busca de horários. */
export const MAX_SEARCH_DAYS = 7;
/** Horários oferecidos por vez ao cliente. */
export const MAX_OFFERS = 3;
/** Validade de uma oferta (`h1`, `h2`…) por conversa. */
export const OFFER_TTL_MS = 30 * 60 * 1000;
/** Só as N últimas ofertas da conversa continuam válidas. */
export const OFFERS_KEPT = 9;

/** Janela (min) em que uma marcação recém-feita ainda pode ser DESFEITA (`undoBooking`). */
export const UNDO_BOOKING_WINDOW_MIN = 10;

/** Janela (min) em que a criação automática pela mensagem do humano ainda pode ser desfeita (`undoHumanConfirmBooking`). */
export const UNDO_HUMAN_CONFIRM_WINDOW_MIN = 24 * 60;

export const DEFAULT_MIN_NOTICE_MIN = 120;
export const DEFAULT_MAX_ADVANCE_DAYS = 60;
export const DEFAULT_GRID_MIN = 30;

/** Pendência "sem desfecho" (A4): folga após o fim, hora local do aviso diário, janela de leitura e tetos. */
export const DEFAULT_OUTCOME_GRACE_MIN = 120;
export const DEFAULT_OUTCOME_NOTICE_HOUR = 8;
/** Limites da folga configurável (min). */
export const OUTCOME_GRACE_MIN_LIMITS = { min: 30, max: 720 } as const;
/** O job só olha agendamentos que começaram nos últimos N dias (o mais antigo já foi marcado quando estava na janela). */
export const OUTCOME_LOOKBACK_DAYS = 14;
/** Linhas lidas por página do job, e teto da contagem do aviso diário. */
export const OUTCOME_SCAN_PAGE = 100;
export const OUTCOME_NOTICE_CAP = 200;
export const OUTCOME_ORG_PAGE = 100;
/**
 * Prazo do pedido sem resposta (`schedSettings.approval.holdHours`): horas que um `pending_approval` segura a vaga antes de
 * vencer. Faixa 1..168 (uma semana). AUSENTE = sem prazo (só vence quando o horário passa: o comportamento de antes);
 * a tela sugere 24 h ao ligar.
 */
export const APPROVAL_HOLD_HOURS_LIMITS = { min: 1, max: 168 } as const;
export const SUGGESTED_APPROVAL_HOLD_HOURS = 24;
/** Destinatários do aviso diário (mesmo teto das demais notificações da agenda). */
export const OUTCOME_NOTICE_RECIPIENTS_CAP = 25;

/**
 * Teto duro de linhas lidas pela porta para contar o que a IA marcou sozinha hoje (`schedAppointments` por
 * `by_organization_and_origin_and_createdAt`, contagem em memória por `aiAutoBooked`). Pendentes da IA ficam no meio da
 * faixa; estourou sem chegar ao teto da org = FAIL-CLOSED (trata como teto atingido: nasce `pending_approval`).
 * 2 × `MAX_AI_BOOKINGS_PER_ORG_PER_DAY_LIMIT`.
 */
export const AI_DAILY_CAP_SCAN_MAX = 400;

/** Passos de grade aceitos em `schedSettings.gridMinutes`. */
export const GRID_MINUTES_OPTIONS = [5, 10, 15, 20, 30, 60] as const;

/**
 * Juiz de afirmação (D3, `lib/schedClaimJudge.ts`): segunda camada do guard, um classificador LLM que só EXTRAI o que a mensagem da IA
 * afirma. Desligamento GLOBAL (todas as orgs) = `false`; por org, `schedSettings.ai.claimJudge` (ausente = ligado).
 */
export const SCHED_CLAIM_JUDGE_ENABLED = true;
/** Tempo máximo do juiz: passou disso, vale o veredito do léxico (a mensagem já tinha passado por ele). */
export const CLAIM_JUDGE_TIMEOUT_MS = 6_000;

/** Exceções por data (fechar, horário especial, dia extra, bloqueio): dias por pedido e intervalos por linha. A tela importa daqui. */
export const MAX_CLOSURE_DAYS = 60;
export const MAX_EXCEPTION_INTERVALS = 6;

/** Motivo gravado em `cancelReason` ao desfazer a marcação recém-feita (`undoBookingCore`). A tela compara com ele (importa daqui). */
export const UNDO_BOOKING_REASON = "Desfeito ao marcar";

/** Prazo do sinal (`schedSettings.deposit.holdMin`), em minutos. */
/** Sugestão da tela ao ligar o prazo do sinal. */
export const SUGGESTED_DEPOSIT_HOLD_MIN = 30;
/** Sinal pago registrado pela equipe, em centavos (até R$ 100.000,00). */
export const DEPOSIT_PAID_CENTS_MAX = 10_000_000;
/** Quantas pessoas a org pode escolher para receber os pedidos para aprovar. */
export const APPROVAL_NOTIFY_MAX = 25;
export const DEPOSIT_HOLD_MIN_LIMITS = { min: 5, max: 720 } as const;
/** Comprovante enviado até isto ANTES do pedido também vale. */
export const DEPOSIT_RECEIPT_LOOKBACK_MS = 15 * 60_000;
