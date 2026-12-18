/**
 * Regras puras do stepper de canais (modais Assinar e Trocar plano). O servidor valida e calcula o
 * preço; aqui só os limites do stepper e a dica de "outro plano compensa" (catálogo em `convex/lib/plans`).
 */
import { EXTRA_CHANNEL_BRL, GROUPS_ADDON_BRL, PLANS, type PlanKey } from "../../convex/lib/plans";
import { t } from "@lingui/core/macro";

/** Teto de exibição do stepper quando o plano não tem teto de canais extra. */
export const UNCAPPED_EXTRA_STEPPER_MAX = 20;

const SELF_SERVICE: readonly PlanKey[] = ["essencial", "profissional", "escala"];

export interface ChannelStepperBounds {
  included: number;
  /** Quantos extras o stepper permite. */
  maxExtra: number;
}

export function channelStepperBounds(plan: PlanKey): ChannelStepperBounds {
  const def = PLANS[plan];
  const included = typeof def.channels === "number" ? def.channels : 1;
  return { included, maxExtra: def.maxExtraChannels ?? UNCAPPED_EXTRA_STEPPER_MAX };
}

export function clampExtraChannels(plan: PlanKey, extra: number): number {
  const { maxExtra } = channelStepperBounds(plan);
  if (!Number.isFinite(extra)) return 0;
  return Math.min(maxExtra, Math.max(0, Math.floor(extra)));
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 canais (1 incluído + 2 extras)" */
export function channelsSummaryText(plan: PlanKey, extra: number): string {
  const { included } = channelStepperBounds(plan);
  const total = included + extra;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
  if (extra === 0) return `${noun(total, "canal", "canais")} (${total === 1 ? "incluído" : "todos incluídos"})`;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
  return `${noun(total, "canal", "canais")} (${included} ${included === 1 ? "incluído" : "incluídos"} + ${noun(extra, "extra", "extras")})`;
}

export function extraChannelsCostText(extra: number): string {
  const custo = extra * EXTRA_CHANNEL_BRL;
  return extra === 0 ? t`Sem custo extra` : t`+ R$ ${custo}/mês (R$ ${EXTRA_CHANNEL_BRL} por canal extra)`;
}

function monthlyListBrl(plan: PlanKey, extra: number, groupsAddon: boolean): number {
  return PLANS[plan].monthlyBrl + extra * EXTRA_CHANNEL_BRL + (groupsAddon && plan === "essencial" ? GROUPS_ADDON_BRL : 0);
}

/**
 * Outro plano que comporta a mesma quantidade de canais e custa igual ou menos (preço de tabela).
 * O add-on Grupos só existe no Essencial (os outros planos já trazem Grupos). `null` quando o atual é o melhor.
 */
export function cheaperPlanHint(
  plan: PlanKey,
  extra: number,
  groupsAddon: boolean,
  /** Plano que nunca é sugerido (o plano atual da assinatura). */
  exclude?: PlanKey,
): { plan: PlanKey; text: string } | null {
  const needed = channelStepperBounds(plan).included + extra;
  const current = monthlyListBrl(plan, extra, groupsAddon);
  let best: { plan: PlanKey; price: number } | null = null;
  for (const other of SELF_SERVICE) {
    if (other === plan || other === exclude) continue;
    const bounds = channelStepperBounds(other);
    const otherExtra = Math.max(0, needed - bounds.included);
    if (otherExtra > bounds.maxExtra) continue;
    const price = monthlyListBrl(other, otherExtra, groupsAddon);
    if (price <= current && (best === null || price < best.price)) best = { plan: other, price };
  }
  if (!best) return null;
  const diff = current - best.price;
  const nomePlano = PLANS[best.plan].label;
  const preco = best.price;
  return {
    plan: best.plan,
    text:
      diff === 0
        ? t`O plano ${nomePlano} comporta ${needed} canais por R$ ${preco}/mês, o mesmo valor.`
        : t`O plano ${nomePlano} comporta ${needed} canais por R$ ${preco}/mês, R$ ${diff} a menos.`,
  };
}

/** Troca de plano: preserva o TOTAL de canais escolhido, limitado ao que o plano novo comporta. */
export function extrasPreservingTotal(fromPlan: PlanKey, fromExtra: number, toPlan: PlanKey): number {
  const total = channelStepperBounds(fromPlan).included + Math.max(0, fromExtra);
  return clampExtraChannels(toPlan, Math.max(0, total - channelStepperBounds(toPlan).included));
}
