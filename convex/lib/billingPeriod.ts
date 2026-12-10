/**
 * Fim do ciclo pago (puro). Regra única: vencimento (`dueDate`) da ÚLTIMA fatura paga + 1 ciclo.
 * Não usa o `nextDueDate` da assinatura do Asaas, que pode já apontar para o ciclo seguinte (cobrança
 * gerada com antecedência). Datas em ms, meia-noite UTC (como `billingInvoices.dueDate`).
 */
export type PeriodCycle = "monthly" | "yearly" | "quarterly" | null | undefined;

const MONTHS: Record<"monthly" | "yearly" | "quarterly", number> = { monthly: 1, quarterly: 3, yearly: 12 };

/** Soma meses em UTC mantendo o dia, limitado ao último dia do mês de destino (31/01 + 1 = 28/02). */
export function addMonthsUtc(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(day, last));
}

/** `dueDate` da última fatura paga + 1 ciclo. Ciclo ausente conta como mensal. */
export function periodEndAfter(lastPaidDueDate: number, cycle: PeriodCycle): number {
  return addMonthsUtc(lastPaidDueDate, MONTHS[cycle ?? "monthly"]);
}

type PeriodInvoice = {
  kind: string;
  status: string;
  dueDate: number;
  amountCents: number;
  providerSubscriptionId?: string;
};

/**
 * Última fatura de assinatura PAGA da assinatura atual (maior vencimento). Faturas antigas sem o id
 * da assinatura contam; as de OUTRA assinatura (antes de um upgrade) não.
 */
export function lastPaidSubscriptionInvoice<T extends PeriodInvoice>(
  invoices: readonly T[],
  subscriptionIds: ReadonlyArray<string | undefined>
): T | null {
  const ids = subscriptionIds.filter((i): i is string => i !== undefined);
  let last: T | null = null;
  for (const inv of invoices) {
    if (inv.kind !== "subscription" || inv.status !== "paid") continue;
    if (inv.providerSubscriptionId !== undefined && !ids.includes(inv.providerSubscriptionId)) continue;
    if (!last || inv.dueDate > last.dueDate) last = inv;
  }
  return last;
}

/**
 * Período atual da assinatura. `currentPeriodEnd` gravado vale; se ausente (org que pagou antes de o
 * app gravá-lo), calcula pela MESMA regra: vencimento da última fatura paga + 1 ciclo (e o início é
 * esse vencimento). `lastPaid` serve também de fonte do valor da próxima cobrança.
 */
export function resolvePeriod<T extends PeriodInvoice>(args: {
  currentPeriodEnd?: number;
  cycle: PeriodCycle;
  invoices: readonly T[];
  subscriptionIds: ReadonlyArray<string | undefined>;
}): { periodStart: number | null; periodEnd: number | null; lastPaid: T | null } {
  const lastPaid = lastPaidSubscriptionInvoice(args.invoices, args.subscriptionIds);
  if (args.currentPeriodEnd !== undefined) {
    return { periodStart: lastPaid?.dueDate ?? null, periodEnd: args.currentPeriodEnd, lastPaid };
  }
  if (!lastPaid) return { periodStart: null, periodEnd: null, lastPaid: null };
  return { periodStart: lastPaid.dueDate, periodEnd: periodEndAfter(lastPaid.dueDate, args.cycle), lastPaid };
}

/**
 * Período gravado por um pagamento confirmado (puro). O fim nunca recua: um `PAYMENT_RECEIVED` tardio
 * do ciclo anterior (cartão: o RECEIVED chega semanas depois do CONFIRMED) não pode encolher o ciclo.
 * Devolve só os campos a gravar: `currentPeriodStart` muda apenas quando o fim anda para frente
 * (estritamente). Sem fim gravado, vale o comportamento antigo (início agora, fim = `nextDue`).
 */
export function nextPaidPeriod(args: {
  currentStart?: number;
  currentEnd?: number;
  nextDue?: number;
  now: number;
}): { currentPeriodStart?: number; currentPeriodEnd?: number } {
  const { currentStart, currentEnd, nextDue, now } = args;
  if (currentEnd === undefined) {
    return { currentPeriodStart: now, ...(nextDue !== undefined ? { currentPeriodEnd: nextDue } : {}) };
  }
  if (nextDue !== undefined && nextDue > currentEnd) return { currentPeriodStart: now, currentPeriodEnd: nextDue };
  return { ...(currentStart !== undefined ? { currentPeriodStart: currentStart } : {}), currentPeriodEnd: currentEnd };
}

/**
 * Data do Asaas ("AAAA-MM-DD") para um instante de cobrança. Dia gravado em meia-noite UTC
 * (`currentPeriodEnd`, `cancelAt` vindo dele, vencimento) = o próprio dia UTC: o fuso de Brasília o
 * recuaria um dia (E2E 08/12: ciclo pago até 08/01 virou 1ª cobrança em 07/01). Outro instante
 * (ex.: `now`) = o dia em Brasília.
 */
export function billingDayOf(ms: number): string {
  if (ms % DAY_MS === 0) return new Date(ms).toISOString().slice(0, 10);
  return saoPauloDay(ms);
}

/** `billingDayOf(ms)`, mas nunca antes de hoje (dia de `now` em Brasília). Datas ISO comparam como texto. */
export function billingDayNotBefore(ms: number, now: number): string {
  const day = billingDayOf(ms);
  const today = saoPauloDay(now);
  return day > today ? day : today;
}

const DAY_MS = 24 * 60 * 60 * 1000;
function saoPauloDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

/** "14/12/2026" de um dia gravado em meia-noite UTC (`currentPeriodEnd`, vencimento): sem fuso local, que recuaria o dia. */
export function formatDueDay(ms: number): string {
  return new Date(ms).toLocaleDateString("pt-BR", { timeZone: "UTC" });
}

/** Carência depois do vencimento: o PAYMENT_OVERDUE grava `graceUntil` = vencimento + isto. */
export const PAST_DUE_GRACE_DAYS = 7;
export const PAST_DUE_GRACE_MS = PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000;

/**
 * Carência do atraso vencida (P1.1): org `past_due` com `graceUntil` (vencimento + 7 dias, gravado pelo
 * PAYMENT_OVERDUE) já passado. Só leitura: alimenta o relatório e a sentinela; nada corta a conta.
 */
export function pastDueGraceExpired(status: string | undefined, graceUntil: number | undefined, now: number): boolean {
  return status === "past_due" && graceUntil !== undefined && graceUntil <= now;
}
