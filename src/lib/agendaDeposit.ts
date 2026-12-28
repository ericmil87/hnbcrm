/**
 * Agenda: sinal do pedido (`schedAppointments.deposit`), regra PURA da tela: em que ponto está e o que dizer à equipe.
 * "Comprovante recebido" = chegou imagem ou arquivo do cliente; se é mesmo um pagamento, quem confere é a pessoa.
 */
import { t } from "@lingui/core/macro";

export interface DepositInfo {
  newPeople: number;
  dueAt: number;
  receiptAt?: number;
  expiredAt?: number;
  lateReceiptAt?: number;
  /** Sem comprovante, mas a vaga não cai mais pelo prazo. */
  noDeadline?: boolean;
  /** Valor lido na imagem pela IA de visão (só para mostrar; nunca confirma pagamento). */
  amount?: string;
}
export type DepositState = "received" | "missing" | "expired" | "late";

/** `null` = sem sinal, o pedido já foi decidido ou a equipe já registrou o pagamento (`paid`). */
export function depositState(status: string, d: DepositInfo | undefined, paid?: { cents: number }): DepositState | null {
  if (!d || paid || status !== "pending_approval") return null;
  if (d.lateReceiptAt !== undefined) return "late";
  if (d.expiredAt !== undefined) return "expired";
  return d.receiptAt !== undefined ? "received" : "missing";
}

/** Selo curto da fila. */
export function depositBadge(state: DepositState): string {
  switch (state) {
    case "received":
      return t`Comprovante recebido`;
    case "missing":
      return t`Comprovante não recebido`;
    case "expired":
      return t`Vaga liberada sem comprovante`;
    case "late":
      return t`Comprovante chegou depois do prazo`;
  }
}

/** Frase do painel do agendamento. */
export function depositNotice(state: DepositState, d: DepositInfo): string {
  const valor = d.amount;
  switch (state) {
    case "received":
      return valor ? t`O cliente enviou um arquivo (valor lido: ${valor}). Confira o comprovante na conversa antes de aprovar.` : t`O cliente enviou um arquivo. Confira o comprovante na conversa antes de aprovar.`;
    case "missing":
      if (d.noDeadline) return t`O comprovante do sinal ainda não chegou. A vaga não é mais liberada pelo prazo: aprove ou recuse.`;
      return t`O comprovante do sinal ainda não chegou. Sem ele, a vaga é liberada no fim do prazo.`;
    case "expired":
      return t`O comprovante do sinal não chegou no prazo e a vaga foi liberada. Se o cliente ainda quiser, marque de novo.`;
    case "late":
      return t`O comprovante chegou depois de a vaga ser liberada. Responda ao cliente na conversa e marque de novo: ele não é avisado sozinho.`;
  }
}

/** Texto da confirmação ao aprovar sem comprovante; `undefined` = aprova como sempre. */
export const approveWarning = (status: string, d: DepositInfo | undefined, paid?: { cents: number }): string | undefined =>
  depositState(status, d, paid) === "missing" ? t`O comprovante do sinal ainda não chegou. Aprovar mesmo assim?` : undefined;
