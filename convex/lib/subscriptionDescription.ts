/**
 * Descrição da assinatura no Asaas (v0.84.1). Puro.
 *
 * A assinatura que o Checkout do Asaas cria nasce com `description` vazia e as cobranças mensais herdam
 * vazio (os `items` do checkout só aparecem na página). Toda vez que a assinatura passa a refletir um plano
 * o app grava esta descrição pela porta `asaasApi.setSubscriptionDescription` (ou no MESMO PUT de valor,
 * `updateSubscription({ description })`). Sem nome de org nem dado do cliente.
 *
 * Ex.: "HNBCRM Essencial mensal + 2 canais extras + Grupos com IA".
 */
import { PLANS, type PlanKey } from "./plans";
import { extraChannelsItemName, GROUPS_ITEM_NAME } from "./checkoutItems";

/** Limite defensivo (o Asaas aceita mais; a maior descrição possível tem ~60 caracteres). */
export const SUBSCRIPTION_DESCRIPTION_MAX = 200;

export function subscriptionDescription(args: {
  plan: PlanKey;
  cycle: "monthly" | "yearly";
  extraChannels?: number;
  groupsAddon?: boolean;
}): string {
  const parts = [`HNBCRM ${PLANS[args.plan].label} ${args.cycle === "yearly" ? "anual" : "mensal"}`];
  const extras = Number.isSafeInteger(args.extraChannels) && (args.extraChannels as number) > 0 ? (args.extraChannels as number) : 0;
  if (extras > 0) parts.push(extraChannelsItemName(extras));
  // Grupos com IA é add-on só de quem tem teto de add-on (Essencial); nos outros já vem no plano.
  if (args.groupsAddon === true && PLANS[args.plan].groupsAddonMax !== undefined) parts.push(GROUPS_ITEM_NAME);
  const text = parts.join(" + ");
  return text.length <= SUBSCRIPTION_DESCRIPTION_MAX ? text : text.slice(0, SUBSCRIPTION_DESCRIPTION_MAX).trimEnd();
}

type SubLike = {
  providerSubscriptionId?: string;
  billingCycle?: "monthly" | "yearly" | "quarterly";
  addons?: { extraChannels?: number; groupsAddon?: boolean };
  pendingPlanChange?: { plan: PlanKey };
  cancelAt?: number;
  scheduledChange?: { plan: PlanKey; cycle: "monthly" | "yearly"; groupsAddon?: boolean; extraChannels?: number };
};
type BillingLike = { plan?: PlanKey; status: string; extraChannels?: number; addons?: { groups?: boolean } };

/**
 * Descrição que a assinatura gravada da org deveria ter, ou `null` = não mexer (sem assinatura vinculada,
 * cancelamento agendado (a assinatura já foi apagada no Asaas), org cancelada, sem plano ou ciclo trimestral).
 * Troca agendada (`scheduledChange`) vale: o PUT de valor/ciclo dela já foi feito na hora do pedido, então as
 * próximas cobranças já são do plano novo.
 */
export function expectedSubscriptionDescription(billing: BillingLike | undefined, sub: SubLike | null): string | null {
  if (!sub?.providerSubscriptionId || sub.cancelAt !== undefined) return null;
  if (!billing || billing.status === "canceled") return null;
  const change = sub.scheduledChange;
  if (change) {
    return subscriptionDescription({
      plan: change.plan,
      cycle: change.cycle,
      extraChannels: change.extraChannels ?? sub.addons?.extraChannels ?? billing.extraChannels ?? 0,
      groupsAddon: change.groupsAddon === true,
    });
  }
  const plan = sub.pendingPlanChange?.plan ?? billing.plan;
  if (!plan) return null;
  const cycle = sub.billingCycle;
  if (cycle !== "monthly" && cycle !== "yearly") return null;
  return subscriptionDescription({
    plan,
    cycle,
    extraChannels: sub.addons?.extraChannels ?? billing.extraChannels ?? 0,
    groupsAddon: sub.addons?.groupsAddon ?? billing.addons?.groups ?? false,
  });
}

/** A descrição lida no Asaas precisa de PUT? (vazia ou diferente da esperada). */
export function descriptionNeedsUpdate(current: string | null | undefined, expected: string): boolean {
  return (current ?? "").trim() !== expected;
}
