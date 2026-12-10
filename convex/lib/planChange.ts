/**
 * Troca de plano/ciclo de quem já paga (puro). A MESMA decisão serve a `billing.changePlan` e à
 * prévia `previewCheckout({mode:"change"})`: a prévia nunca diverge do que é enviado ao Asaas.
 *
 * Upgrade justo (08/12/2026, U1/U2): no MESMO ciclo, o upgrade (plano, canais extras ou add-on) vale
 * agora e cobra só a diferença proporcional aos dias restantes (`prorataFor`), na mesma assinatura e sem
 * mudar a data da próxima cobrança. Downgrade, redução de canais e QUALQUER troca de ciclo (mensal <->
 * anual) valem no fim do ciclo pago (U3), sem devolução: o ciclo pago nunca é cobrado duas vezes.
 */
import type { Doc } from "../_generated/dataModel";
import { priceCheckout, FALE_COM_A_GENTE_EMPRESA, type CheckoutCycle, type CheckoutPrice } from "./checkoutPricing";
import { EXTRA_CHANNELS_INVALID, prorataFor, resolveExtraChannels, type Prorata } from "./prorata";
import { ANNUAL_MONTHS_CHARGED, type PlanKey } from "./plans";

export type PlanChangeKind = "upgrade" | "downgrade" | "same";

type Shape = { plan: PlanKey; cycle: CheckoutCycle; chargeBrl: number };

/** Mensalidade equivalente: no anual o cliente paga 10 meses por 12. */
export function equivalentMonthlyBrl(cycle: CheckoutCycle, chargeBrl: number): number {
  return cycle === "yearly" ? chargeBrl / (ANNUAL_MONTHS_CHARGED + 2) : chargeBrl;
}

/**
 * Maior mensalidade equivalente, ou mensal -> anual, é upgrade; menor, ou anual -> mensal, é
 * downgrade; igual em tudo é "same" (nada a fazer). No mesmo plano o ciclo decide (mensal ->
 * anual custa mais adiantado, mesmo com a mensalidade equivalente menor).
 */
export function classifyPlanChange(current: Shape, next: Shape): PlanChangeKind {
  const cents = (n: number) => Math.round(n * 100);
  if (current.plan === next.plan) {
    if (current.cycle !== next.cycle) return current.cycle === "monthly" ? "upgrade" : "downgrade";
    const a = cents(current.chargeBrl);
    const b = cents(next.chargeBrl);
    return b > a ? "upgrade" : b < a ? "downgrade" : "same";
  }
  const a = cents(equivalentMonthlyBrl(current.cycle, current.chargeBrl));
  const b = cents(equivalentMonthlyBrl(next.cycle, next.chargeBrl));
  return b > a ? "upgrade" : "downgrade";
}

export const CHANGE_NEEDS_SUBSCRIPTION =
  "Para trocar de plano você precisa de uma assinatura ativa. Assine um plano em Configurações › Uso e fatura.";
export const CHANGE_UNSUPPORTED_CYCLE = "Seu ciclo de cobrança atual não permite troca online. Fale com a gente: contato@hnbcrm.com";
export const CHANGE_CANCELING = "Sua assinatura está com cancelamento agendado. Reative antes de trocar de plano.";
export const CHANGE_SAME = "Você já está nesse plano e ciclo.";
export const CHANGE_OPEN_INVOICE = "Você tem uma fatura em aberto. Pague antes de trocar de plano.";
export const CHANGE_NO_PERIOD_END = "Não conseguimos confirmar o fim do seu ciclo agora. Tente de novo em instantes.";

export type ChangeOrgInfo = {
  status: string | null;
  plan: PlanKey | null;
  /** Ciclo da assinatura atual (`orgSubscriptions.billingCycle`). */
  cycle: "monthly" | "yearly" | "quarterly" | null;
  groupsAddon: boolean;
  extraChannels: number;
  priceLock: NonNullable<Doc<"organizations">["billing"]>["priceLock"] | null;
  hasSubscription: boolean;
  /** Cancelamento agendado (`cancelAt`): reative antes de trocar. */
  canceling: boolean;
  currentPeriodEnd: number | null;
  /**
   * Cartão (PR 3): troca da forma de pagamento em andamento (`pendingUpgrade.kind === "switch"`) ou checkout
   * de cartão aberto. Trocar de plano por cima disso deixaria duas assinaturas novas disputando o lugar.
   */
  paymentSwitchPending?: boolean;
};

export const CHANGE_PAYMENT_SWITCH_PENDING = "Conclua ou cancele a troca da forma de pagamento antes de trocar de plano.";

export type PlanChangeEvaluation =
  | {
      ok: true;
      kind: PlanChangeKind;
      price: CheckoutPrice;
      currentChargeBrl: number;
      /** Fim do ciclo pago quando a troca vale no próximo ciclo (`null` se ainda não conhecido). */
      effectiveAt?: number | null;
      /** `now` = upgrade no mesmo ciclo (pró-rata hoje); `next_cycle` = downgrade ou troca de ciclo. */
      timing: "now" | "next_cycle";
      /** Só com `timing: "now"`: diferença proporcional a cobrar hoje. */
      prorata?: Prorata;
      /** Canais extras do plano novo (pedido do cliente, validado no teto do plano). */
      extraChannels: number;
    }
  | { ok: false; refusal: string };

export function evaluatePlanChange(args: {
  plan: PlanKey;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  org: ChangeOrgInfo;
  now: number;
  /** Canais extras pedidos (C1). Ausente = os atuais (preservados, mesmo acima do teto dado por op). */
  extraChannels?: number;
  /**
   * Upgrade justo ligado para a org (mesma flag do cartão, `BILLING_CARD_CHECKOUT`). `false` = a decisão da
   * main de antes de 08/12: upgrade (inclusive mensal -> anual) vale agora com o valor cheio, sem pró-rata
   * nem canais pedidos; downgrade no fim do ciclo. Padrão `true`.
   */
  fair?: boolean;
}): PlanChangeEvaluation {
  const { org } = args;
  if (args.plan === "empresa" || org.plan === "empresa") return { ok: false, refusal: FALE_COM_A_GENTE_EMPRESA };
  // Cancelamento agendado antes de tudo: a assinatura já foi apagada no Asaas (sem id em cobrança).
  if (org.canceling && (org.status === "active" || org.status === "past_due")) return { ok: false, refusal: CHANGE_CANCELING };
  if (org.paymentSwitchPending === true) return { ok: false, refusal: CHANGE_PAYMENT_SWITCH_PENDING };
  if ((org.status !== "active" && org.status !== "past_due") || !org.plan || !org.hasSubscription) {
    return { ok: false, refusal: CHANGE_NEEDS_SUBSCRIPTION };
  }
  if (org.cycle === "quarterly") return { ok: false, refusal: CHANGE_UNSUPPORTED_CYCLE };
  const currentCycle: CheckoutCycle = org.cycle === "yearly" ? "yearly" : "monthly";
  if (args.fair === false) return legacyEvaluation(args, currentCycle);
  const extras = resolveExtraChannels(args.plan, args.extraChannels, org.extraChannels);
  if (!extras.ok) return { ok: false, refusal: EXTRA_CHANNELS_INVALID };
  const billing = { plan: org.plan, extraChannels: org.extraChannels, priceLock: org.priceLock ?? undefined };
  const target = priceCheckout({
    plan: args.plan,
    cycle: args.cycle,
    groupsAddon: args.groupsAddon,
    billing: { ...billing, extraChannels: extras.value },
    now: args.now,
  });
  if (!target.ok) return { ok: false, refusal: "O add-on Grupos existe só no plano Essencial." };
  const current = priceCheckout({ plan: org.plan, cycle: currentCycle, groupsAddon: org.groupsAddon, billing, now: args.now });
  if (!current.ok) return { ok: false, refusal: FALE_COM_A_GENTE_EMPRESA };
  let kind = classifyPlanChange(
    { plan: org.plan, cycle: currentCycle, chargeBrl: current.price.chargeBrl },
    { plan: args.plan, cycle: args.cycle, chargeBrl: target.price.chargeBrl }
  );
  // Mesmo plano/ciclo/valor, mas outra composição (ex.: tira um canal e liga o add-on pelo mesmo preço) ou
  // redução de canais sem mudança de valor: vale no próximo ciclo como o downgrade.
  const sameShape =
    org.plan === args.plan && currentCycle === args.cycle && org.groupsAddon === args.groupsAddon && org.extraChannels === extras.value;
  if (kind === "same" && !sameShape) kind = "downgrade";
  const base = { ok: true as const, kind, price: target.price, currentChargeBrl: current.price.chargeBrl, extraChannels: extras.value };
  if (kind === "upgrade" && currentCycle === args.cycle) {
    if (org.currentPeriodEnd === null) return { ok: false, refusal: CHANGE_NO_PERIOD_END };
    const prorata = prorataFor({
      currentChargeCents: Math.round(current.price.chargeBrl * 100),
      targetChargeCents: Math.round(target.price.chargeBrl * 100),
      periodEnd: org.currentPeriodEnd,
      cycle: currentCycle,
      now: args.now,
    });
    // Ciclo vencido sem renovação registrada ainda (0 dias): não dá para cotar o que resta.
    if (prorata.daysLeft === 0) return { ok: false, refusal: CHANGE_NO_PERIOD_END };
    return { ...base, timing: "now", prorata };
  }
  if (kind === "same") return { ...base, timing: "next_cycle" };
  return { ...base, timing: "next_cycle", effectiveAt: org.currentPeriodEnd };
}

/** Decisão de antes do upgrade justo (flag desligada): idêntica à da main. */
function legacyEvaluation(
  args: { plan: PlanKey; cycle: CheckoutCycle; groupsAddon: boolean; org: ChangeOrgInfo; now: number },
  currentCycle: CheckoutCycle
): PlanChangeEvaluation {
  const { org } = args;
  const orgPlan = org.plan as PlanKey; // conferido por quem chama (pagante com plano)
  const billing = { plan: orgPlan, extraChannels: org.extraChannels, priceLock: org.priceLock ?? undefined };
  const target = priceCheckout({ plan: args.plan, cycle: args.cycle, groupsAddon: args.groupsAddon, billing, now: args.now });
  if (!target.ok) return { ok: false, refusal: "O add-on Grupos existe só no plano Essencial." };
  const current = priceCheckout({ plan: orgPlan, cycle: currentCycle, groupsAddon: org.groupsAddon, billing, now: args.now });
  if (!current.ok) return { ok: false, refusal: FALE_COM_A_GENTE_EMPRESA };
  const kind = classifyPlanChange(
    { plan: org.plan as PlanKey, cycle: currentCycle, chargeBrl: current.price.chargeBrl },
    { plan: args.plan, cycle: args.cycle, chargeBrl: target.price.chargeBrl }
  );
  return {
    ok: true,
    kind,
    price: target.price,
    currentChargeBrl: current.price.chargeBrl,
    extraChannels: org.extraChannels,
    timing: kind === "downgrade" ? "next_cycle" : "now",
    ...(kind === "downgrade" ? { effectiveAt: org.currentPeriodEnd } : {}),
  };
}

/** A trava de preço vale só no plano que ela cobriu: ao trocar de plano, perde o valor combinado. */
export function lockAfterPlanChange<L extends { monthlyBrl?: number; discountPct?: number }>(
  lock: L | undefined,
  fromPlan: PlanKey | undefined,
  toPlan: PlanKey
): L | undefined {
  if (!lock || fromPlan === toPlan) return lock;
  if (lock.discountPct === undefined) return undefined;
  return { ...lock, monthlyBrl: undefined };
}
