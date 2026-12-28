/**
 * Regras de número de Relatórios: porcentagem só com base suficiente, variação escrita e nunca só
 * cor, e moedas nunca somadas. Puro (o texto sai no idioma ativo).
 */
import { t } from "@lingui/core/macro";
import { formatLocale } from "@/i18n/formatLocale";
import { formatCount, formatMoneyShort } from "@/lib/format";
import type { StatDelta } from "@/components/ui/charts/StatNumber";

/** Abaixo disto a porcentagem engana ("67%" de 6): mostra "4 de 6". */
export const MIN_PERCENT_BASE = 20;
/** Variação menor que isto é ruído: "quase igual". */
const FLAT_RATIO = 0.05;

export interface MoneyTotal {
  currency: string;
  total: number;
}

/** 0,234 → "23%". */
export function formatPercent(ratio: number): string {
  return new Intl.NumberFormat(formatLocale(), { style: "percent", maximumFractionDigits: 0 }).format(ratio);
}

/** "x de y" em porcentagem; `null` quando a base é pequena demais. Parte nunca passa do todo. */
export function percentText(count: number, base: number): string | null {
  if (base < MIN_PERCENT_BASE) return null;
  const ratio = Math.min(1, Math.max(0, count / base));
  // Arredondar para 0% ou 100% esconderia que há (ou falta) alguém.
  if (ratio > 0 && ratio < 0.005) return t`menos de 1%`;
  if (ratio < 1 && ratio >= 0.995) return t`mais de 99%`;
  return formatPercent(ratio);
}

export function countOfText(count: number, base: number): string {
  const part = formatCount(count);
  const whole = formatCount(base);
  return t`${part} de ${whole}`;
}

/** "31 de 142 (22%)"; sem base suficiente, só "4 de 6". */
export function ratioText(count: number, base: number): string {
  const percent = percentText(count, base);
  const of = countOfText(count, base);
  return percent ? `${of} (${percent})` : of;
}

/**
 * Variação contra o período anterior. Com base pequena vai a diferença ("2 a mais"), porque "+100%" de
 * 1 para 2 não diz nada. `format` escreve a diferença (dinheiro, por exemplo).
 */
export function describeDelta(
  current: number,
  previous: number,
  { base = previous, format = formatCount }: { base?: number; format?: (n: number) => string } = {}
): StatDelta {
  const diff = current - previous;
  if (diff === 0) return { direction: "flat", text: t`igual` };
  const direction = diff > 0 ? "up" : "down";
  if (previous <= 0 || base < MIN_PERCENT_BASE) {
    const amount = format(Math.abs(diff));
    return { direction, text: diff > 0 ? t`${amount} a mais` : t`${amount} a menos` };
  }
  const ratio = Math.abs(diff) / previous;
  if (ratio < FLAT_RATIO) return { direction: "flat", text: t`quase igual` };
  return { direction, text: formatPercent(ratio) };
}

/** Cada moeda em separado, a maior primeiro: "R$ 18,4 mil e US$ 900". */
export function moneyTotalsText(values: readonly MoneyTotal[], currency: string): string {
  if (values.length === 0) return formatMoneyShort(0, currency);
  return [...values]
    .sort((a, b) => b.total - a.total)
    .map((v) => formatMoneyShort(v.total, v.currency))
    .reduce((left, right) => t`${left} e ${right}`);
}

/** O valor na moeda pedida; as outras não entram. */
export function totalIn(values: readonly MoneyTotal[], currency: string): number {
  return values.find((v) => v.currency === currency)?.total ?? 0;
}

/** A moeda dos gráficos: a da conta quando houve venda nela (ou nenhuma venda), senão a de maior valor. */
export function mainCurrency(values: readonly MoneyTotal[], currency: string): string {
  if (values.length === 0 || values.some((v) => v.currency === currency)) return currency;
  return [...values].sort((a, b) => b.total - a.total)[0].currency;
}
