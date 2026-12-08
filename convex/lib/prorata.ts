/**
 * Upgrade justo (pedido do Eric, 08/12/2026; `temp/asaas-cartao-recorrente/PLANO-UPGRADE-JUSTO-CANAIS.md`).
 * Puro: pró-rata diário do upgrade no meio do ciclo, validação dos canais extras pedidos pelo cliente e
 * a referência (`externalReference`) da cobrança avulsa.
 *
 * Regra (U1/U2): cobra hoje `(valor_novo − valor_atual) × dias_restantes / dias_do_ciclo`, arredondado ao
 * centavo, sobre o valor de CADA cobrança da assinatura (mensal, ou o anual no ciclo anual). Dias restantes:
 * de hoje (dia em Brasília) até o próximo vencimento (`currentPeriodEnd`, dia em meia-noite UTC). Dias do
 * ciclo: do vencimento anterior (próximo − 1 ciclo) ao próximo. A data da próxima cobrança não muda.
 */
import { addMonthsUtc } from "./billingPeriod";
import { PLANS, type PlanKey } from "./plans";

const DAY_MS = 86_400_000;

/** Mínimo de uma cobrança no cartão do Asaas: abaixo disso o upgrade vale já, sem cobrança (U1). */
export const MIN_PRORATA_CHARGE_CENTS = 500;

/** Teto de canais extras pedidos online quando o plano não tem limite (Escala): acima disso, comercial. */
export const MAX_ONLINE_EXTRA_CHANNELS = 20;

/** Pedido de pró-rata sem conclusão: depois disto a cobrança avulsa no cartão é conferida pela conciliação. */
export const ADJUSTMENT_CARD_STALE_MS = 10 * 60_000;
/** Fatura avulsa (Pix/boleto) do upgrade não paga: cancelada depois disto (vence no mesmo dia). */
export const ADJUSTMENT_INVOICE_TTL_MS = 3 * DAY_MS;
/** Conciliação do ajuste: 1 min, 5 min, 30 min, 2 h, 24 h depois do pedido (o cron diário segue depois). */
export const RECONCILE_ADJUSTMENT_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 24 * 3_600_000] as const;

export type Prorata = {
  /** Diferença proporcional a cobrar hoje (centavos; 0 se não há diferença ou não restam dias). */
  amountCents: number;
  daysLeft: number;
  cycleDays: number;
  /** `false` quando `amountCents` < `MIN_PRORATA_CHARGE_CENTS`: aplica sem cobrar. */
  chargeNow: boolean;
};

/** Dia de hoje em Brasília como índice de dia UTC (sem importar `checkoutPricing`, que importa este arquivo). */
const brazilDayIndex = (ms: number) =>
  Math.floor(Date.parse(`${new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })}T00:00:00Z`) / DAY_MS);

/**
 * Pró-rata do upgrade. `periodEnd` = próximo vencimento (meia-noite UTC). Ciclo anual = 12 meses.
 * Valor em centavos para não acumular erro de ponto flutuante.
 */
export function prorataFor(args: {
  currentChargeCents: number;
  targetChargeCents: number;
  periodEnd: number;
  cycle: "monthly" | "yearly";
  now: number;
}): Prorata {
  const months = args.cycle === "yearly" ? 12 : 1;
  const start = addMonthsUtc(args.periodEnd, -months);
  const endDay = Math.floor(args.periodEnd / DAY_MS);
  const cycleDays = Math.max(1, endDay - Math.floor(start / DAY_MS));
  const daysLeft = Math.min(cycleDays, Math.max(0, endDay - brazilDayIndex(args.now)));
  const diff = Math.max(0, args.targetChargeCents - args.currentChargeCents);
  const amountCents = Math.round((diff * daysLeft) / cycleDays);
  return { amountCents, daysLeft, cycleDays, chargeNow: amountCents >= MIN_PRORATA_CHARGE_CENTS };
}

/** Teto de canais extras do plano para o pedido online (Escala sem limite = `MAX_ONLINE_EXTRA_CHANNELS`). */
export function maxExtraChannelsOnline(plan: PlanKey): number {
  const max = PLANS[plan].maxExtraChannels;
  return max === null ? MAX_ONLINE_EXTRA_CHANNELS : max;
}

export const EXTRA_CHANNELS_INVALID = "Quantidade de canais inválida para esse plano.";

/** Canais extras pedidos pelo cliente (C1): inteiro de 0 ao teto do plano. Ausente = mantém `current` (sem cortar). */
export function resolveExtraChannels(plan: PlanKey, requested: number | undefined, current: number): { ok: true; value: number } | { ok: false } {
  if (requested === undefined) {
    // Mantém o que a org tem, mesmo acima do teto (canais dados por op): só o pedido explícito é validado.
    return { ok: true, value: Math.max(0, Math.floor(current)) };
  }
  if (!Number.isInteger(requested) || requested < 0 || requested > maxExtraChannelsOnline(plan)) return { ok: false };
  return { ok: true, value: requested };
}

/** `externalReference` da cobrança avulsa do upgrade: `upg:<orgId>:<nonce>` (até 100 caracteres no Asaas). */
export function adjustmentExternalReference(organizationId: string, nonce: string): string {
  return `upg:${organizationId}:${nonce}`;
}

export function isAdjustmentReference(ref: string | null | undefined): ref is string {
  return typeof ref === "string" && /^upg:[^:]{1,64}:[A-Za-z0-9_-]{8,40}$/.test(ref);
}

/** Valor em reais com vírgula ("R$ 12,34") para a mensagem de recusa. */
export function brlOfCents(cents: number): string {
  return `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;
}

export const ADJUSTMENT_CARD_REFUSED = (cents: number) =>
  `O cartão recusou a cobrança de ${brlOfCents(cents)}. Troque o cartão em Configurações › Uso e fatura e tente de novo.`;
export const ADJUSTMENT_PENDING = "Já existe um ajuste de plano sendo processado. Aguarde alguns minutos.";
export const ADJUSTMENT_INVOICE_OPEN =
  "Você já tem uma fatura do ajuste de plano em aberto. Pague essa fatura ou aguarde ela expirar para pedir outra troca.";
export const ADJUSTMENT_NO_TOKEN =
  "Não conseguimos usar o cartão salvo agora. Troque o cartão em Configurações › Uso e fatura e tente de novo.";
export const CHANGE_QUIET_UPGRADE = "Para fazer o upgrade nesta conta, fale com a gente: contato@hnbcrm.com";
export const ADJUSTMENT_ABANDON_FAILED =
  "Não conseguimos encerrar a fatura do ajuste de plano agora. Tente de novo em instantes ou fale com a gente: contato@hnbcrm.com";
export const ADJUSTMENT_BASE_CHANGED = "O valor da sua assinatura mudou enquanto você pedia a troca. Confira a prévia e tente de novo.";
/** Prefixo do erro de evento para cobrança `upg:` paga sem pedido (relatório `upgOrphans`). */
export const UPG_ORPHAN = "upg_orphan";
