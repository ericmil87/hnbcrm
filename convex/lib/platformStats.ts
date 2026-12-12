/**
 * Rollups diários da PLATAFORMA (painel /admin). Porta única de escrita dos contadores de
 * evento: `bumpPlatformStat`. Um documento por dia civil de São Paulo em `platformDailyStats`
 * (`schemaPlatform.ts`), lido pelo painel sem nenhum `.collect()` em tabela que cresce.
 *
 * Segurança da porta: o chamador (cadastro de org, pagamento relido, troca de status) NUNCA
 * escreve o doc do dia na própria transação. `bumpPlatformStat` só AGENDA
 * `internal.platformStats.internalBump` (runAfter 0): o doc do dia é quente (rajada de
 * renovações do Asaas, cron de cadastros), e um conflito de escrita (OCC) nele faria o Convex
 * repetir ou derrubar a mutation de cobrança. O agendamento só é gravado se a transação do
 * negócio for gravada, então a contagem continua atada à transição (nada conta se o negócio
 * reverter). Validação/erro de agendamento é logado e engolido: o negócio não depende da métrica.
 *
 * Idempotência: os ganchos ficam onde o ESTADO transiciona (status do plano sai de não pagante
 * para pagante; `paidAt` da fatura é carimbado pela 1ª vez; `refundedAt` da fatura é carimbado
 * pela 1ª vez), nunca no recebimento do evento. Webhook reprocessado não conta de novo.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { ANNUAL_MONTHS_CHARGED, type BillingStatus } from "./plans";
import { estimateInvoice } from "./billingMath";

// ── Dia civil de São Paulo ──────────────────────────────────────────────────────

/**
 * São Paulo é UTC−3 fixo desde o fim do horário de verão (decreto 9.772/2019). Offset fixo em vez
 * de `Intl`: puro, determinístico e o mesmo no runtime Convex e no teste.
 */
export const SAO_PAULO_OFFSET_MS = 3 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

/** "AAAA-MM-DD" do dia civil de São Paulo que contém `ms`. */
export function spDayKey(ms: number): string {
  return new Date(ms - SAO_PAULO_OFFSET_MS).toISOString().slice(0, 10);
}

/** Instante (ms UTC) da meia-noite de São Paulo do dia `day`; `null` se o formato for inválido. */
export function spDayStart(day: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return null;
  return ms + SAO_PAULO_OFFSET_MS;
}

/** Dia anterior ("AAAA-MM-DD"). */
export function previousSpDay(day: string): string {
  const start = spDayStart(day);
  if (start === null) throw new Error(`dia inválido: ${day}`);
  return spDayKey(start - 1);
}

// ── Contadores ──────────────────────────────────────────────────────────────────

/** Métricas de evento que a porta aceita (`ticketsOpened` é do módulo de suporte). */
export type PlatformMetric =
  | "signups"
  | "orgsCreated"
  | "trialsStarted"
  | "subscriptionsActivated"
  | "subscriptionsCanceled"
  | "paymentsCount"
  | "paymentsCents"
  | "refundsCents"
  | "ticketsOpened"
  | "channelsConnected"
  | "orgsActivated"
  | "firstPayments"
  | "activeUsers"
  | "activeOrgs"
  | "orgsFirstAiAttendance";

export const PLATFORM_METRICS: readonly PlatformMetric[] = [
  "signups",
  "orgsCreated",
  "trialsStarted",
  "subscriptionsActivated",
  "subscriptionsCanceled",
  "paymentsCount",
  "paymentsCents",
  "refundsCents",
  "ticketsOpened",
  "channelsConnected",
  "orgsActivated",
  "firstPayments",
  "activeUsers",
  "activeOrgs",
  "orgsFirstAiAttendance",
];

export type DayCounters = Pick<
  Doc<"platformDailyStats">,
  | "signups"
  | "orgsCreated"
  | "trialsStarted"
  | "subscriptionsActivated"
  | "subscriptionsCanceled"
  | "paymentsCount"
  | "paymentsCents"
  | "refundsCents"
>;

export function emptyDayCounters(): DayCounters {
  return {
    signups: 0,
    orgsCreated: 0,
    trialsStarted: 0,
    subscriptionsActivated: 0,
    subscriptionsCanceled: 0,
    paymentsCount: 0,
    paymentsCents: 0,
    refundsCents: 0,
  };
}

/** Lê ou cria o doc do dia (uma leitura por índice). */
export async function getOrCreateDayDoc(ctx: MutationCtx, day: string, now: number): Promise<Doc<"platformDailyStats">> {
  const existing = await ctx.db
    .query("platformDailyStats")
    .withIndex("by_day", (q) => q.eq("day", day))
    .first();
  if (existing) return existing;
  const id = await ctx.db.insert("platformDailyStats", { day, ...emptyDayCounters(), updatedAt: now });
  return (await ctx.db.get(id))!;
}

/** Valor aceito pela porta (inteiro positivo finito), senão `null`. */
export function normalizeStatAmount(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const delta = Math.round(amount);
  return delta > 0 ? delta : null;
}

/**
 * Porta única: AGENDA a soma de `amount` (inteiro finito; 0/negativo/NaN = no-op) na métrica do
 * dia de SP de `at`. Nunca lança e nunca escreve o doc do dia na transação do chamador (ver o
 * cabeçalho): devolve `false` quando não agendou.
 */
export async function bumpPlatformStat(
  ctx: MutationCtx,
  metric: PlatformMetric,
  amount: number = 1,
  at: number = Date.now(),
): Promise<boolean> {
  try {
    if (!PLATFORM_METRICS.includes(metric)) return false;
    const delta = normalizeStatAmount(amount);
    if (delta === null || !Number.isFinite(at)) return false;
    await ctx.scheduler.runAfter(0, internal.platformStats.internalBump, { metric, amount: delta, at });
    return true;
  } catch (e) {
    console.error(`[platformStats] falha ao agendar ${metric}: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** Escrita de fato (só `platformStats.internalBump`, em transação própria). */
export async function applyPlatformStat(ctx: MutationCtx, metric: PlatformMetric, amount: number, at: number): Promise<boolean> {
  const delta = normalizeStatAmount(amount);
  if (!PLATFORM_METRICS.includes(metric) || delta === null || !Number.isFinite(at)) return false;
  const now = Date.now();
  const doc = await getOrCreateDayDoc(ctx, spDayKey(at), now);
  const current = (doc[metric] as number | undefined) ?? 0;
  await ctx.db.patch(doc._id, { [metric]: current + delta, updatedAt: now });
  return true;
}

type BillingStatusOrNone = BillingStatus | null | undefined;

const PAYING = new Set(["active", "past_due"]);

/**
 * Gancho de `applySubscriptionChange`: conta só a TRANSIÇÃO de status (nunca o evento).
 * Ativação = de qualquer estado não pagante (sem billing, legacy, trial, read_only, canceled)
 * para `active`/`past_due`; `past_due -> active` não é ativação. Cancelamento = entrada em
 * `canceled`.
 */
export async function notePlanStatusTransition(
  ctx: MutationCtx,
  before: BillingStatusOrNone,
  after: BillingStatusOrNone,
  at: number,
): Promise<void> {
  if (before === after) return;
  if (after && PAYING.has(after) && !(before && PAYING.has(before))) {
    await bumpPlatformStat(ctx, "subscriptionsActivated", 1, at);
  }
  if (after === "canceled") await bumpPlatformStat(ctx, "subscriptionsCanceled", 1, at);
}

type InvoiceStatus = Doc<"billingInvoices">["status"];

/**
 * Gancho de toda escrita de status em `billingInvoices`. Devolve os campos a mesclar na MESMA
 * escrita da fatura (`refundedAt` quando o estorno conta).
 *  - Pagamento conta só quando a fatura vira `paid` e ainda não tinha `paidAt` (1º carimbo):
 *    `paid -> pending (contestação) -> paid` não conta de novo.
 *  - Estorno conta uma vez por fatura: quando ela vira `refunded` sem `refundedAt` gravado;
 *    `refunded -> paid -> refunded` não infla `refundsCents`.
 */
export async function noteInvoiceStatusTransition(
  ctx: MutationCtx,
  before: Pick<Doc<"billingInvoices">, "status" | "paidAt" | "refundedAt"> | null | undefined,
  after: InvoiceStatus,
  amountCents: number,
  at: number,
  /** Org (e fatura, se já existe) para decidir `firstPayments`; sem ela a métrica não é contada. */
  owner?: { organizationId: Id<"organizations">; invoiceId?: Id<"billingInvoices"> },
): Promise<{ refundedAt?: number }> {
  const cents = Number.isFinite(amountCents) ? Math.max(0, Math.round(amountCents)) : 0;
  if (after === "paid" && before?.paidAt === undefined) {
    await bumpPlatformStat(ctx, "paymentsCount", 1, at);
    if (cents > 0) await bumpPlatformStat(ctx, "paymentsCents", cents, at);
    // Cliente novo pagante: nenhuma OUTRA fatura da org jamais teve `paidAt` (paga ou estornada).
    if (owner && !(await orgHasOtherPaidInvoice(ctx, owner.organizationId, owner.invoiceId))) {
      await bumpPlatformStat(ctx, "firstPayments", 1, at);
    }
  }
  if (after === "refunded" && before?.refundedAt === undefined) {
    if (cents > 0) await bumpPlatformStat(ctx, "refundsCents", cents, at);
    return { refundedAt: at };
  }
  return {};
}

/** Faturas lidas por org na checagem de "1º pagamento" (poucas por org; teto de segurança). */
const FIRST_PAYMENT_SCAN = 200;

/** Alguma fatura da org (fora `exceptId`) já teve `paidAt` (por índice da org, até 200). */
export async function orgHasOtherPaidInvoice(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  exceptId?: Id<"billingInvoices">,
): Promise<boolean> {
  const rows = await ctx.db
    .query("billingInvoices")
    .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", organizationId))
    .take(FIRST_PAYMENT_SCAN);
  return rows.some((r) => r._id !== exceptId && r.paidAt !== undefined);
}

// ── MRR ─────────────────────────────────────────────────────────────────────────

const CYCLE_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 } as const;

type OrgForMrr = Pick<Doc<"organizations">, "billing" | "settings">;
type SubForMrr = Pick<Doc<"orgSubscriptions">, "chargeCents" | "billingCycle" | "discount"> | null | undefined;

/**
 * MRR de UMA org, em centavos inteiros (equivalente mensal da receita recorrente contratada):
 *  - só org com `billing.status` `active` ou `past_due` e com plano; fora: legacy, sem billing,
 *    trial, read_only, canceled, VIP (`billing.quiet`) e org de demonstração (`demoMode`);
 *  - valor = `orgSubscriptions.chargeCents` (o valor de CADA cobrança da assinatura, já com
 *    add-ons, canais extras, trava e desconto, como foi para o Asaas) ÷ meses do ciclo
 *    (mensal 1, trimestral 3, anual 12);
 *  - sem `chargeCents` (venda manual antiga): tabela do plano por `estimateInvoice` (unidades,
 *    canais extras, add-on de grupos, `priceLock`), anual = 10 mensalidades ÷ 12, menos
 *    `orgSubscriptions.discount.pct` enquanto vale (`until` ausente ou futuro);
 *  - `cancelAt` agendado continua contando até o fim do ciclo (a receita ainda é recorrente);
 *  - resultado ≤ 0 (100% de desconto) = 0, e a org não conta como pagante.
 * Excedente, pacotes, implantação e ajustes pró-rata ficam fora (não são recorrentes).
 */
export function monthlyRecurringCents(org: OrgForMrr, sub: SubForMrr, now: number): number {
  const b = org.billing;
  if (!b || !b.plan || !PAYING.has(b.status)) return 0;
  if (b.quiet === true) return 0;
  if (org.settings?.demoMode === true) return 0;
  const cycle = sub?.billingCycle ?? "monthly";
  const months = CYCLE_MONTHS[cycle] ?? 1;
  let cents: number;
  if (sub?.chargeCents !== undefined && Number.isFinite(sub.chargeCents)) {
    cents = sub.chargeCents / months;
  } else {
    const est = estimateInvoice({
      plan: b.plan,
      units: b.units,
      extraChannels: b.extraChannels,
      groupsAddon: b.addons?.groups === true,
      priceLock: b.priceLock ?? null,
      now,
    });
    let monthlyBrl = est.recurringBrl;
    if (cycle === "yearly") monthlyBrl = (monthlyBrl * ANNUAL_MONTHS_CHARGED) / 12;
    const d = sub?.discount;
    if (d && Number.isFinite(d.pct) && (d.until === undefined || d.until > now)) {
      monthlyBrl = monthlyBrl * (1 - Math.min(100, Math.max(0, d.pct)) / 100);
    }
    cents = monthlyBrl * 100;
  }
  const rounded = Math.round(cents);
  return rounded > 0 ? rounded : 0;
}

/** Status de plano para o agregado `orgsByStatus` (org sem billing conta como legacy). */
export function statusBucket(org: Pick<Doc<"organizations">, "billing">):
  "trial" | "active" | "past_due" | "read_only" | "canceled" | "legacy" {
  return org.billing?.status ?? "legacy";
}
