/**
 * Cópia e regras de exibição da troca de plano justa (pró-rata). O CONTRATO do backend ainda não
 * existe: `UpgradeQuote` é a forma que o front espera (o servidor calcula; o front só mostra) e
 * `quoteFromPreview` é o único ponto a ligar quando o contrato chegar.
 */
import { t } from "@lingui/core/macro";
import { formatChargeDay } from "./checkoutForm";
import { formatDayUtc, formatMoney } from "./format";

export interface UpgradeQuote {
  kind: "upgrade" | "downgrade";
  method: "card" | "invoice";
  /** `now` cobra a diferença hoje e vale já; `next_cycle` vale em `effectiveAt`, sem cobrança agora. */
  timing: "now" | "next_cycle";
  /** Diferença proporcional a cobrar hoje (R$). */
  prorataBrl: number;
  /** Dias que faltam no ciclo (base do pró-rata). */
  daysRemaining: number;
  cycleDays: number;
  /** Pró-rata abaixo do mínimo do cartão: o plano vale já, sem cobrança. */
  belowMinimum: boolean;
  /** Próxima cobrança (AAAA-MM-DD), que não muda no upgrade. */
  nextChargeAt: string | null;
  /** Valor de cada cobrança a partir da próxima, já com o plano novo (R$). */
  newChargeBrl: number;
  /** Início do que vale no próximo ciclo (ms). */
  effectiveAt: number | null;
}

interface PreviewWithQuote {
  quote?: (Omit<UpgradeQuote, "kind"> & { kind: UpgradeQuote["kind"] | "same" }) | null;
}

/** Cotação do servidor (`previewCheckout` em modo troca); `same` não tem cotação. */
export function quoteFromPreview(preview: unknown): UpgradeQuote | null {
  const q = (preview as PreviewWithQuote | null | undefined)?.quote;
  if (!q || q.kind === "same") return null;
  return { ...q, kind: q.kind };
}

const brl = (v: number) => formatMoney(v);

/** Pró-rata abaixo do mínimo: aplica o plano e cobra só a partir do próximo ciclo. */
export function isFreeUpgrade(q: UpgradeQuote): boolean {
  return q.timing === "now" && q.belowMinimum;
}

/** Texto do que acontece ao confirmar a troca. */
export function quoteNotice(q: UpgradeQuote): string {
  if (q.timing === "next_cycle") {
    const when = q.effectiveAt != null ? formatDayUtc(q.effectiveAt) : null;
    const quando = when ?? t`a próxima renovação`;
    return t`Vale a partir de ${quando}, sem devolução.`;
  }
  const next = formatChargeDay(q.nextChargeAt);
  if (isFreeUpgrade(q)) {
    const proxima = next ?? t`a próxima cobrança`;
    return t`Sem cobrança agora; o valor novo vale a partir de ${proxima}.`;
  }
  const amount = brl(q.prorataBrl);
  if (q.method === "invoice") {
    return t`Geramos uma fatura de ${amount} (diferença proporcional) com vencimento hoje; o plano muda quando ela for paga.`;
  }
  const novoValor = brl(q.newChargeBrl);
  const diasRestantes = q.daysRemaining;
  if (next) {
    return q.daysRemaining === 1
      ? t`Você paga hoje ${amount}, diferença proporcional ao 1 dia que falta no ciclo. A próxima cobrança continua em ${next}, já com o valor novo de ${novoValor}.`
      : t`Você paga hoje ${amount}, diferença proporcional aos ${diasRestantes} dias que faltam no ciclo. A próxima cobrança continua em ${next}, já com o valor novo de ${novoValor}.`;
  }
  return q.daysRemaining === 1
    ? t`Você paga hoje ${amount}, diferença proporcional ao 1 dia que falta no ciclo.`
    : t`Você paga hoje ${amount}, diferença proporcional aos ${diasRestantes} dias que faltam no ciclo.`;
}

/** Rótulo do botão de confirmar. */
export function quoteConfirmLabel(q: UpgradeQuote): string {
  if (q.timing === "next_cycle" || isFreeUpgrade(q)) return t`Confirmar troca`;
  if (q.method === "invoice") return t`Confirmar e gerar fatura`;
  const valor = brl(q.prorataBrl);
  return t`Confirmar e pagar ${valor}`;
}

/** Upgrade no cartão paga na hora, sem ir ao Asaas. */
export function quotePaysInPlace(q: UpgradeQuote): boolean {
  return q.timing === "now" && q.method === "card" && !isFreeUpgrade(q);
}

/** Recusa do cartão na cobrança do upgrade (a ação "Trocar cartão" vem do painel). */
export function cardDeclinedText(amountBrl: number | null): string {
  if (amountBrl == null) {
    return t`O cartão recusou a cobrança. Troque o cartão em Configurações › Uso e fatura e tente de novo.`;
  }
  const valor = brl(amountBrl);
  return t`O cartão recusou a cobrança de ${valor}. Troque o cartão em Configurações › Uso e fatura e tente de novo.`;
}
