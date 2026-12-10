/**
 * Fluxos de ciclo de vida da assinatura no Asaas (troca de plano, cancelamento, reativação,
 * reembolso, dados de cobrança). Chamados só pelas actions de `billing.ts`, depois de autorizar e
 * decidir (as decisões puras estão em `planChange.ts` e `refund.ts`). Toda escrita local passa pelas
 * mutations de `billingAsaas.ts` (porta de cobrança); a API do Asaas só por `asaasApi.ts`.
 */
import { ConvexError } from "convex/values";
import type { Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { lifecycleContextValidator } from "../billingAsaas";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  AsaasError,
  cancelCheckout,
  cancelSubscription,
  createCardSubscriptionWithToken,
  createSubscription,
  getPayment,
  type AsaasSubscription,
  listSubscriptionPayments,
  refundPayment,
  updateSubscription,
  upsertCustomer,
} from "./asaasApi";
import { onlyDigits } from "./brDocument";
import { earliestByDueDate, isPaidStatus } from "./billingInvoices";
import { brazilDay, type CheckoutCycle, type CheckoutPrice } from "./checkoutPricing";
import { billingDayNotBefore, billingDayOf } from "./billingPeriod";
import { checkoutErrorFor, logAsaasFailure, PAYMENT_BEING_PROCESSED } from "./asaasCheckout";
import { isOutcomeUnknown, keepCheckoutLock } from "./checkoutLock";
import { CHANGE_NO_PERIOD_END } from "./planChange";
import { type PlanKey } from "./plans";
import { subscriptionDescription } from "./subscriptionDescription";
import { checkRefund, REFUND_REFUSED_MESSAGE, REFUND_SPECIAL_CASE_MESSAGE } from "./refund";
import { abandonOpenAdjustment } from "./asaasAdjust";

const REFUND_TRY_AGAIN = "Não foi possível estornar agora. Tente de novo em instantes ou fale com a gente: contato@hnbcrm.com";
import { periodEndAfter } from "./billingPeriod";
import { CARD_QUIET_REFUSAL, assertPendingNotPaid, runAsaasCardCheckout } from "./cardCheckout";
import type { CheckoutKind } from "./checkoutLink";

/** Downgrade de assinatura de cartão que o Asaas recusou (ex.: tokenização): nada é gravado. */
export const CARD_CHANGE_REFUSAL = "Para trocar o plano da assinatura no cartão, fale com a gente: contato@hnbcrm.com";
/** D10: cartão -> fatura não é self-service. */
export const CARD_TO_INVOICE_REFUSAL = "Para voltar a pagar por fatura (Pix ou boleto), fale com a gente: contato@hnbcrm.com";
/** VIP (`billing.quiet`) nunca abre cobrança sozinho: reativar (fatura ou cartão) é caso manual. */
export const REACTIVATE_QUIET_REFUSAL = "Para reativar nesta conta, fale com a gente: contato@hnbcrm.com";

export type LifecycleInfo = Infer<typeof lifecycleContextValidator>;

const ASAAS_CYCLE = { monthly: "MONTHLY", yearly: "YEARLY" } as const;
const NOT_AVAILABLE = "Não foi possível concluir agora. Tente de novo em instantes ou fale com a gente.";

const cents = (brl: number) => Math.round(brl * 100);
/**
 * Descrição do plano ATUAL da org (`subscriptionDescription`); sem plano ou ciclo trimestral = sem descrição no PUT.
 * `info.groupsAddon`/`info.extraChannels` vêm de `currentPlanAddons` (a mesma fonte de `expectedSubscriptionDescription`).
 */
function currentDescription(info: LifecycleInfo): { description?: string } {
  if (!info.plan || (info.cycle !== "monthly" && info.cycle !== "yearly")) return {};
  return {
    description: subscriptionDescription({ plan: info.plan, cycle: info.cycle, groupsAddon: info.groupsAddon, extraChannels: info.extraChannels }),
  };
}

/** Uma assinatura que ainda não foi paga pode ser descartada; se já recebeu pagamento, recusa. */
export async function assertNoPaymentThenCancel(subscriptionId: string): Promise<void> {
  try {
    const payments = await listSubscriptionPayments(subscriptionId);
    if (payments.some((p) => isPaidStatus(p.status))) throw new ConvexError(PAYMENT_BEING_PROCESSED);
  } catch (e) {
    if (e instanceof ConvexError) throw e;
    if (!(e instanceof AsaasError && e.status === 404)) throw checkoutErrorFor(e);
  }
  try {
    await cancelSubscription(subscriptionId);
  } catch {
    // já removida
  }
}

/**
 * Fim do ciclo pago em ms: vencimento da última fatura paga + 1 ciclo (`lastPaidDue`). Sem fatura
 * (assinatura antiga sem histórico local) vale o `currentPeriodEnd` gravado. Nunca o `nextDueDate`
 * do Asaas, que pode já apontar para o ciclo seguinte.
 */
export function periodEndOf(info: LifecycleInfo): number {
  if (info.lastPaidDue !== null) return periodEndAfter(info.lastPaidDue, info.cycle);
  if (info.currentPeriodEnd !== null) return info.currentPeriodEnd;
  throw new ConvexError(CHANGE_NO_PERIOD_END);
}

const DAY = 86_400_000;

// Upgrade por assinatura NOVA: o caminho de quem está com a flag `BILLING_CARD_CHECKOUT` desligada
// (o comportamento da main). Com a flag ligada, o upgrade justo (`lib/asaasAdjust.ts`) substitui.
/** Adia a próxima cobrança da assinatura antiga se vence em até 3 dias. `null` = nada a fazer. */
async function pushOldDueDate(info: LifecycleInfo, now: number): Promise<"ok" | "failed" | null> {
  if (!info.providerSubscriptionId) return null;
  let end: number;
  try {
    end = periodEndOf(info);
  } catch {
    return null;
  }
  if (end - now > 3 * DAY) return null;
  const base = Math.max(end, Math.floor(now / DAY) * DAY);
  try {
    await updateSubscription(info.providerSubscriptionId, {
      nextDueDate: new Date(base + 7 * DAY).toISOString().slice(0, 10),
      updatePendingPayments: true,
    });
    return "ok";
  } catch {
    return "failed";
  }
}

/**
 * Upgrade: assinatura NOVA (valor cheio, 1º vencimento hoje, sem crédito do ciclo atual). O plano só
 * troca quando o pagamento dela confirma (webhook). Devolve o link da fatura hospedada.
 */
export async function runUpgrade(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    info: LifecycleInfo;
    plan: PlanKey;
    cycle: CheckoutCycle;
    groupsAddon: boolean;
    price: CheckoutPrice;
    now: number;
  }
): Promise<{ invoiceUrl: string | null }> {
  const { info, price } = args;
  if (!info.providerCustomerId) throw new ConvexError(NOT_AVAILABLE);
  // Troca anterior que ficou sem pagar: sai antes (se ela já recebeu, recusa).
  if (info.pendingUpgradeSubscriptionId) await assertNoPaymentThenCancel(info.pendingUpgradeSubscriptionId);
  let createdId: string | null = null;
  try {
    const subscription = await createSubscription({
      customer: info.providerCustomerId,
      value: price.chargeBrl,
      cycle: ASAAS_CYCLE[args.cycle],
      nextDueDate: brazilDay(args.now),
      description: subscriptionDescription({ plan: args.plan, cycle: args.cycle, groupsAddon: args.groupsAddon, extraChannels: info.extraChannels }),
      externalReference: args.organizationId,
    });
    createdId = subscription.id;
    let first: Awaited<ReturnType<typeof listSubscriptionPayments>>[number] | undefined;
    try {
      first = earliestByDueDate(await listSubscriptionPayments(subscription.id));
    } catch {
      // o link também chega pelo webhook PAYMENT_CREATED
    }
    // A próxima cobrança da assinatura ANTIGA vence em ≤ 3 dias: adia 7 dias para o cliente não pagar
    // as duas. Falhou: só audit (o estorno automático pós-upgrade cobre o resto).
    const oldDueDatePush = await pushOldDueDate(info, args.now);
    await ctx.runMutation(internal.billingAsaas.internalSaveUpgrade, {
      organizationId: args.organizationId,
      subscriptionId: subscription.id,
      plan: args.plan,
      cycle: args.cycle,
      groupsAddon: args.groupsAddon,
      monthlyCents: cents(price.monthlyBrl),
      chargeCents: cents(price.chargeBrl),
      ...(info.pendingUpgradeSubscriptionId ? { canceledSubscriptionId: info.pendingUpgradeSubscriptionId } : {}),
      ...(oldDueDatePush ? { oldDueDatePush } : {}),
      ...(first
        ? {
            firstPayment: {
              id: first.id,
              subscription: subscription.id,
              status: first.status,
              value: first.value,
              dueDate: first.dueDate,
              invoiceUrl: first.invoiceUrl ?? null,
              billingType: first.billingType,
              description: first.description ?? null,
            },
          }
        : {}),
    });
    return { invoiceUrl: first?.invoiceUrl ?? null };
  } catch (e) {
    // Limpeza falhou: sobrou assinatura no Asaas; a trava de 60 s fica (um novo clique criaria outra).
    let cleanupFailed = false;
    if (createdId) {
      try {
        await cancelSubscription(createdId);
      } catch {
        cleanupFailed = true;
      }
    }
    const err = checkoutErrorFor(e);
    throw cleanupFailed ? keepCheckoutLock(err) : err;
  }
}

/**
 * Downgrade: o Asaas passa a cobrar o valor/ciclo novo nas PRÓXIMAS cobranças (a cobrança já gerada
 * do próximo ciclo e ainda não paga é reprecificada) e o app guarda a troca para `effectiveAt`
 * (fim do ciclo pago), que o cron aplica.
 */
export async function runDowngrade(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    info: LifecycleInfo;
    plan: PlanKey;
    cycle: CheckoutCycle;
    groupsAddon: boolean;
    price: CheckoutPrice;
    currentChargeBrl: number;
    /** Canais extras (C1) a partir do próximo ciclo; ausente = mantém. */
    extraChannels?: number;
  }
): Promise<{ effectiveAt: number }> {
  const { info, price } = args;
  if (!info.providerSubscriptionId) throw new ConvexError(NOT_AVAILABLE);
  const effectiveAt = periodEndOf(info);
  const currentCycle: CheckoutCycle = info.cycle === "yearly" ? "yearly" : "monthly";
  try {
    // Cartão: o mesmo PUT de VALOR/ciclo para as próximas cobranças (G4: exige tokenização em PROD,
    // aprovada); NUNCA `nextDueDate` (não move a cobrança gerada, spike 7d).
    await updateSubscription(info.providerSubscriptionId, {
      value: price.chargeBrl,
      cycle: ASAAS_CYCLE[args.cycle],
      // As próximas cobranças já são do plano novo: a descrição vai no MESMO PUT (v0.84.1).
      description: subscriptionDescription({
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon: args.groupsAddon,
        extraChannels: args.extraChannels ?? info.extraChannels,
      }),
      updatePendingPayments: true,
    });
  } catch (e) {
    // Recusado pelo Asaas (ex.: tokenização desligada): nada foi gravado. Cartão = "fale com a gente".
    // Sem resposta, 5xx ou 2xx ilegível: o PUT pode ter valido; mensagem genérica e a trava fica.
    if (info.paymentMethod === "card" && !isOutcomeUnknown(e)) throw new ConvexError(CARD_CHANGE_REFUSAL);
    throw checkoutErrorFor(e);
  }
  try {
    await ctx.runMutation(internal.billingAsaas.internalSaveScheduledChange, {
      organizationId: args.organizationId,
      currentPeriodEnd: effectiveAt,
      scheduledChange: {
        plan: args.plan,
        cycle: args.cycle,
        effectiveAt,
        chargeCents: cents(price.chargeBrl),
        groupsAddon: args.groupsAddon,
        ...(args.extraChannels !== undefined ? { extraChannels: args.extraChannels } : {}),
      },
    });
  } catch (e) {
    // Gravação local falhou: devolve o valor antigo ao Asaas para não cobrar diferente do app.
    try {
      await updateSubscription(info.providerSubscriptionId, {
        value: info.chargeCents !== null ? info.chargeCents / 100 : args.currentChargeBrl,
        cycle: ASAAS_CYCLE[currentCycle],
        ...currentDescription(info),
        updatePendingPayments: true,
      });
    } catch {
      // melhor esforço
    }
    throw e;
  }
  return { effectiveAt };
}

/** Desfaz a troca agendada: restaura o valor/ciclo atuais no Asaas e limpa a agenda. */
export async function runCancelScheduledChange(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; info: LifecycleInfo; currentChargeBrl: number }
): Promise<void> {
  const { info } = args;
  if (!info.providerSubscriptionId) throw new ConvexError(NOT_AVAILABLE);
  const currentCycle: CheckoutCycle = info.cycle === "yearly" ? "yearly" : "monthly";
  try {
    await updateSubscription(info.providerSubscriptionId, {
      value: info.chargeCents !== null ? info.chargeCents / 100 : args.currentChargeBrl,
      cycle: ASAAS_CYCLE[currentCycle],
      ...currentDescription(info),
      updatePendingPayments: true,
    });
  } catch (e) {
    throw checkoutErrorFor(e);
  }
  await ctx.runMutation(internal.billingAsaas.internalClearScheduledChange, { organizationId: args.organizationId });
}

/**
 * Cancelamento: apaga a assinatura no Asaas agora (nenhuma cobrança nova) e agenda o fim do acesso
 * para o fim do ciclo já pago. O status segue `active` até `cancelAt` (o cron encerra).
 */
export type DiscardedScheduledChange = {
  plan: PlanKey;
  cycle: "monthly" | "yearly";
  effectiveAt: number;
  chargeCents: number;
  extraChannels?: number;
  groupsAddon?: boolean;
};

export async function runCancel(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; info: LifecycleInfo; now: number }
): Promise<{ cancelAt: number; discardedScheduledChange?: DiscardedScheduledChange }> {
  const { info } = args;
  if (!info.providerSubscriptionId) throw new ConvexError(NOT_AVAILABLE);
  const cancelAt = Math.max(periodEndOf(info), args.now);
  // Checkout de cartão aberto (troca/upgrade): se já foi pago, recusa (aguarde); senão é encerrado.
  await assertPendingNotPaid(ctx, args.organizationId, info.pendingCheckout ?? null);
  await cancelOpenCheckout(info);
  try {
    await cancelSubscription(info.providerSubscriptionId);
  } catch (e) {
    if (!(e instanceof AsaasError && e.status === 404)) throw checkoutErrorFor(e);
  }
  let canceledPending: string | undefined;
  if (info.pendingUpgradeSubscriptionId) {
    try {
      await cancelSubscription(info.pendingUpgradeSubscriptionId);
    } catch {
      // melhor esforço: a fatura dela é cancelada localmente
    }
    canceledPending = info.pendingUpgradeSubscriptionId;
  }
  const saved = await ctx.runMutation(internal.billingAsaas.internalSaveCancel, {
    organizationId: args.organizationId,
    cancelAt,
    ...(canceledPending ? { canceledPendingSubscriptionId: canceledPending } : {}),
  });
  const d = saved.discardedScheduledChange;
  return {
    cancelAt,
    ...(d
      ? {
          discardedScheduledChange: {
            plan: d.plan,
            cycle: d.cycle,
            effectiveAt: d.effectiveAt,
            chargeCents: d.chargeCents,
            ...(d.extraChannels !== undefined ? { extraChannels: d.extraChannels } : {}),
            ...(d.groupsAddon !== undefined ? { groupsAddon: d.groupsAddon } : {}),
          },
        }
      : {}),
  };
}

/** Reativa antes do fim: assinatura nova, 1º vencimento no `cancelAt` (nada é cobrado agora). */
export async function runReactivate(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; info: LifecycleInfo; plan: PlanKey; cycle: CheckoutCycle; chargeBrl: number; cancelAt: number }
): Promise<void> {
  const { info } = args;
  if (!info.providerCustomerId) throw new ConvexError(NOT_AVAILABLE);
  let subscription: AsaasSubscription;
  try {
    subscription = await createSubscription({
      customer: info.providerCustomerId,
      value: args.chargeBrl,
      cycle: ASAAS_CYCLE[args.cycle],
      nextDueDate: billingDayOf(args.cancelAt),
      description: subscriptionDescription({ plan: args.plan, cycle: args.cycle, groupsAddon: info.groupsAddon, extraChannels: info.extraChannels }),
      externalReference: args.organizationId,
    });
  } catch (e) {
    throw checkoutErrorFor(e);
  }
  await saveReactivated(ctx, args.organizationId, subscription.id);
}

export const REACTIVATE_NEEDS_CHECKOUT = "needs_checkout" as const;

/**
 * Reativação no CARTÃO (B1, E2E 09/12): sem página e sem cobrança hoje. Assinatura nova no MESMO cliente com o
 * cartão salvo (token lido em `asaasApi.ts`), valor atual, 1ª cobrança no fim do ciclo pago (`cancelAt`); o
 * vínculo é imediato (`internalSaveReactivate` limpa o `cancelAt`). Sem token ou recusa do Asaas (4xx, nada
 * criado) = `needs_checkout` (quem chama abre o checkout recorrente, como antes). Rede/5xx: erro, trava fica.
 * VIP/`quiet` nunca (D11).
 */
export async function runCardReactivate(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; info: LifecycleInfo; plan: PlanKey; cycle: CheckoutCycle; chargeBrl: number; nextDueDate: string }
): Promise<"done" | typeof REACTIVATE_NEEDS_CHECKOUT> {
  const { info } = args;
  if (info.quiet) throw new ConvexError(CARD_QUIET_REFUSAL);
  const subscriptionIds = info.lastProviderSubscriptionId ? [info.lastProviderSubscriptionId] : [];
  const paymentIds = info.lastPaidPaymentIds ?? [];
  if (!info.providerCustomerId || (subscriptionIds.length === 0 && paymentIds.length === 0)) return REACTIVATE_NEEDS_CHECKOUT;
  let subscription: AsaasSubscription;
  try {
    subscription = await createCardSubscriptionWithToken({
      customer: info.providerCustomerId,
      tokenFrom: { subscriptionIds, paymentIds },
      value: args.chargeBrl,
      cycle: ASAAS_CYCLE[args.cycle],
      nextDueDate: args.nextDueDate,
      description: subscriptionDescription({ plan: args.plan, cycle: args.cycle, groupsAddon: info.groupsAddon, extraChannels: info.extraChannels }),
      externalReference: args.organizationId,
    });
  } catch (e) {
    if (e instanceof AsaasError && e.status === 0 && /sem token/.test(e.message)) return REACTIVATE_NEEDS_CHECKOUT;
    if (e instanceof AsaasError && (e.status === 400 || e.status === 422)) {
      logAsaasFailure(e, "; reativação no cartão salvo recusada, segue pelo checkout");
      return REACTIVATE_NEEDS_CHECKOUT;
    }
    throw checkoutErrorFor(e);
  }
  await saveReactivated(ctx, args.organizationId, subscription.id);
  return "done";
}

/** Grava a assinatura da reativação (e a 1ª fatura); falhou ao gravar = apaga a recém-criada no Asaas. */
async function saveReactivated(ctx: ActionCtx, organizationId: Id<"organizations">, subscriptionId: string): Promise<void> {
  try {
    let first: Awaited<ReturnType<typeof listSubscriptionPayments>>[number] | undefined;
    try {
      first = earliestByDueDate(await listSubscriptionPayments(subscriptionId));
    } catch {
      // o webhook PAYMENT_CREATED traz a fatura
    }
    await ctx.runMutation(internal.billingAsaas.internalSaveReactivate, {
      organizationId,
      subscriptionId,
      ...(first
        ? {
            firstPayment: {
              id: first.id,
              subscription: subscriptionId,
              status: first.status,
              value: first.value,
              dueDate: first.dueDate,
              invoiceUrl: first.invoiceUrl ?? null,
              billingType: first.billingType,
              description: first.description ?? null,
            },
          }
        : {}),
    });
  } catch (e) {
    // Limpeza falhou: sobrou assinatura no Asaas; a trava de 60 s fica (um novo clique criaria outra).
    let cleanupFailed = false;
    try {
      await cancelSubscription(subscriptionId);
    } catch {
      cleanupFailed = true;
    }
    const err = checkoutErrorFor(e);
    throw cleanupFailed ? keepCheckoutLock(err) : err;
  }
}

/**
 * Reembolso automático: só a PRIMEIRA fatura paga, até 168 h depois do pagamento, uma vez. Confere o
 * pagamento no Asaas, estorna o valor total, apaga a assinatura e leva a org a `canceled` (modo
 * leitura, exportação liberada).
 */
export async function runRefund(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; info: LifecycleInfo; now: number }
): Promise<void> {
  const { info } = args;
  const first = info.firstPaid;
  const check = checkRefund({
    invoices: first
      ? [
          {
            _id: first.id,
            status: first.status as "paid" | "refunded",
            paidAt: first.paidAt,
            providerPaymentId: first.providerPaymentId ?? undefined,
            kind: "subscription",
          },
        ]
      : [],
    refundedAt: info.refundedAt ?? undefined,
    orgStatus: info.status ?? "",
    // Cancelamento agendado também conta: a assinatura já foi apagada, mas o pagamento é reembolsável.
    hasProviderSubscription: info.providerSubscriptionId !== null || info.cancelAt !== null,
    paidInvoiceCount: info.paidCount,
    now: args.now,
  });
  if (!check.eligible) {
    throw new ConvexError(check.reason === "several_payments" ? REFUND_SPECIAL_CASE_MESSAGE : REFUND_REFUSED_MESSAGE);
  }
  const paymentId = check.invoice.providerPaymentId as string;
  // Upgrade justo: cobranças do pró-rata pagas voltam JUNTO, desde que todas caiam na janela de 7 dias do
  // 1º pagamento (o cliente desiste de tudo o que pagou na janela). Alguma fora da janela = caso manual.
  const adjustments = info.paidAdjustments ?? [];
  if (adjustments.some((a) => a.paidAt > check.until)) throw new ConvexError(REFUND_SPECIAL_CASE_MESSAGE);
  // Checkout de cartão aberto já pago (troca/upgrade, webhook ainda não chegou): estornar agora deixaria a
  // assinatura nova cobrando. Recusa e pede para aguardar.
  await assertPendingNotPaid(ctx, args.organizationId, info.pendingCheckout ?? null);
  // Fatura do ajuste ainda aberta (não paga): apagada agora que o reembolso é elegível (M2). Cobrança de
  // cartão do ajuste em andamento recusa ("aguarde").
  if (info.pendingAdjustmentMethod) await abandonOpenAdjustment(ctx, args.organizationId);
  // Ajustes ANTES do principal (B1): se algum estorno falhar, nada é cancelado e o cliente tenta de novo
  // (audit high + `adjustmentRefundIssue` no relatório). Já estornado no Asaas conta como feito.
  const refundedAdjustments: string[] = [];
  const failedAdjustments: string[] = [];
  // Estorno sem resposta (rede/tempo): pode ter valido; a trava de 60 s fica (`withCheckoutLock`).
  let unknownOutcome = false;
  for (const a of adjustments) {
    try {
      const p = await getPayment(a.providerPaymentId);
      const st = p.status ?? "";
      if (st === "REFUNDED" || st === "REFUND_REQUESTED" || st === "REFUND_IN_PROGRESS") {
        refundedAdjustments.push(a.providerPaymentId);
        continue;
      }
      if (!isPaidStatus(st)) throw new Error("ajuste sem pagamento estornável");
      await refundPayment(a.providerPaymentId);
      refundedAdjustments.push(a.providerPaymentId);
    } catch (e) {
      if (isOutcomeUnknown(e)) unknownOutcome = true;
      failedAdjustments.push(a.providerPaymentId);
    }
  }
  if (failedAdjustments.length > 0) {
    await ctx.runMutation(internal.billingAdjust.internalRecordAdjustmentRefundFailure, {
      organizationId: args.organizationId,
      failedPaymentIds: failedAdjustments,
      refundedPaymentIds: refundedAdjustments,
    });
    const err = new ConvexError(REFUND_TRY_AGAIN);
    throw unknownOutcome ? keepCheckoutLock(err) : err;
  }
  try {
    // O pagamento tem que estar pago também no Asaas (o estado local pode estar atrasado).
    const payment = await getPayment(paymentId);
    if (!isPaidStatus(payment.status)) throw new ConvexError(REFUND_REFUSED_MESSAGE);
    await refundPayment(paymentId);
  } catch (e) {
    if (e instanceof ConvexError) throw e;
    const err = new ConvexError(REFUND_TRY_AGAIN);
    throw isOutcomeUnknown(e) ? keepCheckoutLock(err) : err;
  }
  // O dinheiro já foi devolvido: o resto é melhor esforço, mas o estado local TEM que refletir.
  await cancelOpenCheckout(info);
  for (const id of [info.providerSubscriptionId, info.pendingUpgradeSubscriptionId]) {
    if (!id) continue;
    try {
      await cancelSubscription(id);
    } catch {
      // já removida
    }
  }
  await ctx.runMutation(internal.billingAsaas.internalFinishRefund, {
    organizationId: args.organizationId,
    providerPaymentId: paymentId,
    ...(refundedAdjustments.length > 0 ? { adjustmentPaymentIds: refundedAdjustments } : {}),
  });
}

/** Encerra o checkout de cartão aberto (melhor esforço; a porta limpa o pendente). */
async function cancelOpenCheckout(info: LifecycleInfo): Promise<void> {
  if (!info.pendingCheckout) return;
  try {
    await cancelCheckout(info.pendingCheckout.checkoutId);
  } catch {
    // expira sozinho; se for pago, vira órfão (audit high + relatório)
  }
}

/**
 * D12: 1ª cobrança do cartão novo numa troca. Cobrança recusada em aberto ou fatura vencida = hoje
 * (quita o atraso); troca voluntária ou fatura -> cartão = fim do ciclo − 1 dia (no mínimo hoje), para
 * a nova confirmar e apagar a antiga antes de ela cobrar. Sem fim de ciclo conhecido = hoje. O fim do
 * ciclo é dia em meia-noite UTC: `billingDayOf` lê o dia UTC (o fuso de Brasília recuaria mais um dia).
 */
export function switchDueDate(info: LifecycleInfo, now: number): string {
  const overdue = info.hasCardIssue === true || info.openInvoices.some((i) => i.status === "overdue");
  if (overdue) return brazilDay(now);
  let end: number;
  try {
    end = periodEndOf(info);
  } catch {
    return brazilDay(now);
  }
  return billingDayNotBefore(end - DAY, now);
}

/**
 * Checkout recorrente de cartão do ciclo de vida (PR 3): `switch`, `upgrade` ou `reactivate`. A troca/
 * upgrade pendente anterior nunca paga sai antes (paga = recusa); checkout de cartão aberto é conferido
 * (pago = recusa) e substituído. A assinatura ATUAL não é tocada aqui: só cai depois do 1º pagamento da
 * nova (`pendingUpgrade`), sem PUT de data (no cartão o adiamento de 7 dias do upgrade por fatura não vale).
 */
export async function runCardLifecycleCheckout(
  ctx: ActionCtx,
  args: {
    organizationId: Id<"organizations">;
    info: LifecycleInfo;
    kind: Exclude<CheckoutKind, "new">;
    plan: PlanKey;
    cycle: CheckoutCycle;
    groupsAddon: boolean;
    monthlyBrl: number;
    chargeBrl: number;
    nextDueDate: string;
    now: number;
  }
): Promise<{ checkoutUrl: string; firstChargeOn: string }> {
  const { info } = args;
  // D11: org em silêncio (VIP) nunca abre checkout de cartão sozinha, em nenhum tipo.
  if (info.quiet) throw new ConvexError(CARD_QUIET_REFUSAL);
  let canceledPendingUpgradeId: string | undefined;
  if (info.pendingUpgradeSubscriptionId) {
    await assertNoPaymentThenCancel(info.pendingUpgradeSubscriptionId);
    canceledPendingUpgradeId = info.pendingUpgradeSubscriptionId;
  }
  // T4: troca de cartão, upgrade e reativação abrem com os dados GRAVADOS de quem paga (rota A, com o endereço
  // de cobrança do T3); faltando algo, com o cliente que a org já tem no Asaas (rota B); 400 = tenta sem nada.
  const payer = await ctx.runQuery(internal.billingAsaas.internalCheckoutPayer, { organizationId: args.organizationId });
  const out = await runAsaasCardCheckout(ctx, {
    organizationId: args.organizationId,
    plan: args.plan,
    cycle: args.cycle,
    groupsAddon: args.groupsAddon,
    extraChannels: info.extraChannels,
    kind: args.kind,
    payer: {
      billingName: payer.billingName,
      document: payer.billingDocument,
      billingEmail: payer.billingEmail,
      billingPhone: payer.billingPhone,
      billingAddress: payer.billingAddress ?? null,
    },
    fallbackCustomerId: info.providerCustomerId,
    monthlyBrl: args.monthlyBrl,
    chargeBrl: args.chargeBrl,
    nextDueDate: args.nextDueDate,
    previousSubscriptionId: null,
    previousPending: info.pendingCheckout ?? null,
    now: args.now,
    ...(canceledPendingUpgradeId ? { canceledPendingUpgradeId } : {}),
  });
  return { checkoutUrl: out.checkoutUrl, firstChargeOn: args.nextDueDate };
}

/** Atualiza o cliente no Asaas e depois os dados guardados no app. */
export async function runUpdateBillingDetails(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; billingName: string; document: string; billingEmail: string }
): Promise<void> {
  const document = onlyDigits(args.document);
  try {
    await upsertCustomer({
      name: args.billingName,
      cpfCnpj: document,
      email: args.billingEmail,
      externalReference: args.organizationId,
    });
  } catch (e) {
    throw checkoutErrorFor(e);
  }
  await ctx.runMutation(internal.billingAsaas.internalSaveBillingDetails, {
    organizationId: args.organizationId,
    billingName: args.billingName,
    billingDocument: document,
    billingEmail: args.billingEmail,
  });
}
