/**
 * Itens da página de pagamento do cartão (T5, sonda de 09/12/2026): plano, canais extras e Grupos com IA
 * em linhas separadas, a partir do valor que o SERVIDOR já calculou. Puro.
 *
 * Regras (medidas na sonda): `items[].name` com mais de 30 caracteres = 400 (S8); 3 itens somam no total
 * da assinatura (S7: 197 + 79 + 99 = 375), então o vínculo por valor (`matchSubscription`) continua valendo.
 *  - nome ≤ 30 e descrição ≤ 150 por construção (e cortados por garantia);
 *  - soma dos itens em centavos = `chargeBrl`, sempre: canais e add-on a preço de tabela, o plano fica com
 *    o resto (trava de preço e desconto ficam na linha do plano);
 *  - se o resto do plano não for positivo (preço negociado abaixo dos extras) ou não houver extra nem
 *    add-on, vai 1 item só, com a composição na descrição.
 */
import { ANNUAL_MONTHS_CHARGED, EXTRA_CHANNEL_BRL, GROUPS_ADDON_BRL, PLANS, type PlanKey } from "./plans";
import type { CheckoutCycle } from "./checkoutPricing";

export const ITEM_NAME_MAX = 30;
export const ITEM_DESCRIPTION_MAX = 150;

export type CheckoutItem = { name: string; description: string; quantity: 1; value: number };

const cut = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max).trimEnd());
const item = (name: string, description: string, cents: number): CheckoutItem => ({
  name: cut(name, ITEM_NAME_MAX),
  description: cut(description, ITEM_DESCRIPTION_MAX),
  quantity: 1,
  value: cents / 100,
});

/** "HNBCRM Profissional (anual)" (27 caracteres no maior caso). */
export function planItemName(plan: PlanKey, cycle: CheckoutCycle): string {
  return cut(`HNBCRM ${PLANS[plan].label}${cycle === "yearly" ? " (anual)" : ""}`, ITEM_NAME_MAX);
}

export const extraChannelsItemName = (n: number) => (n === 1 ? "1 canal extra" : `${n} canais extras`);
export const GROUPS_ITEM_NAME = "Grupos com IA";

export function checkoutItems(args: {
  plan: PlanKey;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  extraChannels: number;
  /** Valor de CADA cobrança da assinatura (R$), calculado no servidor. */
  chargeBrl: number;
}): CheckoutItem[] {
  const yearly = args.cycle === "yearly";
  const months = yearly ? ANNUAL_MONTHS_CHARGED : 1;
  const cycleText = yearly ? `cobrança anual (${ANNUAL_MONTHS_CHARGED} meses)` : "cobrança mensal";
  const chargeCents = Math.round(args.chargeBrl * 100);
  const extras = Number.isSafeInteger(args.extraChannels) && args.extraChannels > 0 ? args.extraChannels : 0;
  const groups = args.groupsAddon && PLANS[args.plan].groupsAddonMax !== undefined;
  const extrasCents = extras * EXTRA_CHANNEL_BRL * 100 * months;
  const groupsCents = groups ? GROUPS_ADDON_BRL * 100 * months : 0;
  const planCents = chargeCents - extrasCents - groupsCents;
  const planName = planItemName(args.plan, args.cycle);
  const planDescription = `Plano ${PLANS[args.plan].label} do HNBCRM, ${cycleText}`;

  if ((extras === 0 && !groups) || planCents <= 0) {
    const parts = [`Plano ${PLANS[args.plan].label}`];
    if (extras > 0) parts.push(extraChannelsItemName(extras));
    if (groups) parts.push(GROUPS_ITEM_NAME);
    return [item(planName, extras === 0 && !groups ? planDescription : `${parts.join(" + ")}, ${cycleText}`, chargeCents)];
  }
  const out = [item(planName, planDescription, planCents)];
  if (extras > 0) {
    out.push(item(extraChannelsItemName(extras), `Canais de WhatsApp além dos incluídos no plano, ${cycleText}`, extrasCents));
  }
  if (groups) out.push(item(GROUPS_ITEM_NAME, `Add-on Grupos com IA do plano Essencial, ${cycleText}`, groupsCents));
  return out;
}
