/**
 * Cópia e regras de exibição da troca de plano justa (pró-rata). O CONTRATO do backend ainda não
 * existe: `UpgradeQuote` é a forma que o front espera (o servidor calcula; o front só mostra) e
 * `quoteFromPreview` é o único ponto a ligar quando o contrato chegar.
 */
import { formatDayUtc, formatMoney } from "./format";

/** Mínimo de cobrança no cartão do Asaas: pró-rata abaixo disso não cobra agora. */
export const MIN_PRORATA_BRL = 5;

export interface UpgradeQuote {
  kind: "upgrade" | "downgrade";
  method: "card" | "invoice";
  /** Diferença proporcional a cobrar hoje (R$); `null` em downgrade. */
  prorataBrl: number | null;
  /** Dias que faltam no ciclo (base do pró-rata). */
  daysRemaining: number | null;
  /** Data (meia-noite UTC, ms) da próxima cobrança, que não muda no upgrade. */
  nextChargeAt: number | null;
  /** Valor da próxima cobrança, já com o plano novo (R$). */
  newChargeBrl: number | null;
  /** Início do downgrade (ms), se for o caso. */
  effectiveAt: number | null;
}

/** Ponto único de ligação do contrato: devolve `null` até o servidor mandar a cotação. */
export function quoteFromPreview(_preview: unknown): UpgradeQuote | null {
  return null;
}

const brl = (v: number) => formatMoney(v);
const day = (ts: number | null) => (ts != null ? formatDayUtc(ts) : null);

/** Pró-rata pequeno demais para o cartão: aplica o plano e cobra só a partir do próximo ciclo. */
export function isFreeUpgrade(q: UpgradeQuote): boolean {
  return q.kind === "upgrade" && q.method === "card" && (q.prorataBrl ?? 0) < MIN_PRORATA_BRL;
}

/** Texto do que acontece ao confirmar a troca. */
export function quoteNotice(q: UpgradeQuote): string {
  if (q.kind === "downgrade") {
    const when = day(q.effectiveAt);
    return `Vale a partir de ${when ?? "a próxima renovação"}, sem devolução.`;
  }
  const next = day(q.nextChargeAt);
  if (isFreeUpgrade(q)) {
    return `Sem cobrança agora; o valor novo vale a partir de ${next ?? "a próxima cobrança"}.`;
  }
  const amount = q.prorataBrl != null ? brl(q.prorataBrl) : "a diferença";
  if (q.method === "invoice") {
    return `Geramos uma fatura de ${amount} (diferença proporcional) com vencimento hoje; o plano muda quando ela for paga.`;
  }
  const days =
    q.daysRemaining == null
      ? " aos dias que faltam no ciclo"
      : q.daysRemaining === 1
        ? " ao 1 dia que falta no ciclo"
        : ` aos ${q.daysRemaining} dias que faltam no ciclo`;
  const tail =
    next && q.newChargeBrl != null ? ` A próxima cobrança continua em ${next}, já com o valor novo de ${brl(q.newChargeBrl)}.` : "";
  return `Você paga hoje ${amount}, diferença proporcional${days}.${tail}`;
}

/** Rótulo do botão de confirmar. */
export function quoteConfirmLabel(q: UpgradeQuote): string {
  if (q.kind === "downgrade" || isFreeUpgrade(q)) return "Confirmar troca";
  if (q.method === "invoice") return "Confirmar e gerar fatura";
  return q.prorataBrl != null ? `Confirmar e pagar ${brl(q.prorataBrl)}` : "Confirmar e pagar";
}

/** Upgrade no cartão paga na hora, sem ir ao Asaas. */
export function quotePaysInPlace(q: UpgradeQuote): boolean {
  return q.kind === "upgrade" && q.method === "card" && !isFreeUpgrade(q);
}

/** Recusa do cartão na cobrança do upgrade (a ação "Trocar cartão" vem do painel). */
export function cardDeclinedText(amountBrl: number | null): string {
  const amount = amountBrl != null ? ` de ${brl(amountBrl)}` : "";
  return `O cartão recusou a cobrança${amount}. Troque o cartão em Configurações › Uso e fatura e tente de novo.`;
}
