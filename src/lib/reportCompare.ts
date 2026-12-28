/**
 * Quando dois períodos podem ser comparados, e com que palavras. Puro.
 * O servidor pode ainda não mandar `measuredSince`: ausente, vale o que a tela já fazia.
 */
import { t } from "@lingui/core/macro";
import { dayBounds } from "../../convex/lib/schedTime";
import type { MoneyTotal } from "@/lib/reportNumbers";
import { previousRange, type DayRange } from "@/lib/reportPeriod";

/**
 * O que o número de antes conta: `closed` = o período de agora já terminou, os dois são inteiros;
 * `same_point` = só até o mesmo ponto; `whole` = o anterior inteiro contra um período que ainda corre.
 */
export type ComparePoint = "closed" | "same_point" | "whole";

/** O instante em que o período anterior estava "no mesmo ponto" (a conta de `previousPeriod` no servidor). */
export function samePointInPrevious(period: DayRange, now: number, timeZone: string): number {
  return now - (dayBounds(period.from, timeZone).start - dayBounds(previousRange(period).from, timeZone).start);
}

/** "antes, 164", dizendo o que o 164 conta. `partialDay` = o período é só o dia de hoje. */
export function beforeText(before: string, point: ComparePoint, partialDay: boolean): string {
  switch (point) {
    case "closed":
      return t`antes, ${before}`;
    case "same_point":
      return partialDay ? t`ontem, até esta hora: ${before}` : t`antes, no mesmo ponto: ${before}`;
    case "whole":
      return partialDay ? t`ontem, o dia todo: ${before}` : t`período anterior completo: ${before}`;
  }
}

/** O período anterior no meio de uma frase ("22 a mais que ..."). */
export function previousName(point: ComparePoint): string {
  switch (point) {
    case "closed":
      return t`no período anterior`;
    case "same_point":
      return t`no período anterior, no mesmo ponto`;
    case "whole":
      return t`no período anterior completo`;
  }
}

export interface Measurement {
  /** `not_measured` = coleta desligada; `not_yet` = a medição começou depois do período, ou nem começou. */
  gap?: "not_measured" | "not_yet";
  /** Dia a mostrar em "Medido desde". */
  measuredSince?: string;
  /** O período anterior foi medido por inteiro. */
  previousMeasured: boolean;
  /** O servidor disse desde quando mede: um zero de antes é zero mesmo. */
  known: boolean;
}

/** `compares` = o cartão mostraria o período anterior: a falta de medida nele também é dita. */
export function measurementOf(
  data: { measured?: boolean; measuredSince?: string | null } | null | undefined,
  period: DayRange,
  compares: boolean
): Measurement {
  if (data?.measured === false) return { gap: "not_measured", previousMeasured: false, known: false };
  const since = data?.measuredSince;
  if (since === undefined) return { previousMeasured: true, known: false };
  if (since === null) return { gap: "not_yet", previousMeasured: false, known: true };
  const previousMeasured = since <= previousRange(period).from;
  const show = since > period.from || (compares && !previousMeasured);
  return { ...(since > period.to ? { gap: "not_yet" as const } : {}), ...(show ? { measuredSince: since } : {}), previousMeasured, known: true };
}

/** Dá para comparar dinheiro? Só com a mesma e única moeda nos dois períodos (período sem venda não atrapalha). */
export function sameCurrency(current: readonly MoneyTotal[], previous: readonly MoneyTotal[], currency: string): boolean {
  return current.length <= 1 && [...current, ...previous].every((v) => v.currency === currency);
}
