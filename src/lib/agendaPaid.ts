/** Agenda: valor do sinal pago (PURO). Separado da marcação rápida para a grade não carregar o fluxo de marcar. */
import { DEPOSIT_PAID_CENTS_MAX } from "../../convex/lib/schedConstants";
import { formatMoney } from "./format";

/** "60", "60,5", "1.200,00", "R$ 60" → centavos; vazio → `undefined`; inválido ou fora do limite → `null`. */
export function parseMoneyCents(raw: string): number | null | undefined {
  const s = raw.replace(/r\$/i, "").replace(/\s/g, "");
  if (s === "") return undefined;
  const grouped = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s);
  const plain = /^\d+([.,]\d{1,2})?$/.test(s);
  if (!grouped && !plain) return null;
  const value = Number(grouped ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", "."));
  const cents = Math.round(value * 100);
  return cents >= 1 && cents <= DEPOSIT_PAID_CENTS_MAX ? cents : null;
}

/** Centavos → o que o campo mostra ("60,00"). */
export const centsToInput = (cents: number | undefined): string => (cents === undefined ? "" : (cents / 100).toFixed(2).replace(".", ","));

/** "R$ 60,00". */
export const depositPaidLabel = (cents: number): string => formatMoney(cents / 100);
/** Curto, para o bloco da grade: "R$ 60" (com centavos só quando há). */
export const depositPaidShort = (cents: number): string => formatMoney(cents / 100, "BRL", cents % 100 === 0 ? { fractionDigits: 0 } : {});
