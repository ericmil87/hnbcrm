import { formatMoney } from "@/lib/format";
import { AlertTriangle, CreditCard, Receipt } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  canCancelSubscription,
  canReactivateSubscription,
  canChangeCard,
  canSwitchToCard,
  changeCardConfirmText,
  endedSubscriptionText,
  isCardSubscription,
  reactivateCardText,
  switchToCardConfirmText,
  cardRefusedText,
  paymentMethodText,
  canRequestRefund,
  cancelConfirmText,
  cancelScheduledText,
  nextChargeText,
  refundConfirmText,
  scheduledChangeText,
  type SubscriptionInfo,
  type RefundBreakdown,
} from "@/lib/subscriptionManagement";

export type ManagementConfirm = "cancel" | "refund" | "switch-card" | "change-card" | null;

export interface SubscriptionManagementViewProps {
  sub: SubscriptionInfo | null | undefined;
  mode: string;
  canManage: boolean;
  now: number;
  /** Valor da 1ª cobrança, para o texto do reembolso (a fatura paga mais recente). */
  refundAmountBrl: number | null;
  /** Total e lista do reembolso (o servidor passa a devolver); ausente = só o valor da 1ª fatura. */
  refundBreakdown?: RefundBreakdown | null;
  /** Ação em andamento (desabilita os botões). */
  busy: boolean;
  confirm: ManagementConfirm;
  onAsk: (c: Exclude<ManagementConfirm, null>) => void;
  onCloseConfirm: () => void;
  onConfirm: () => void;
  onReactivate: () => void;
  onUndoChange: () => void;
  /** Fim do teste (`trialEndsAt`), para a cópia da recusa. */
  trialEndsAt?: number;
  /** A assinatura encerrada teve reembolso (fatura reembolsada). */
  refunded?: boolean;
}

const linkButton =
  "inline-flex min-h-9 items-center text-sm text-text-muted underline underline-offset-2 hover:text-text-primary coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50";

/** Próxima cobrança, cancelamento/mudança agendados e ações da assinatura (cartão "Plano atual"). */
export function SubscriptionManagementView(p: SubscriptionManagementViewProps) {
  if (p.mode === "canceled") {
    return <p className="text-sm text-text-primary">{endedSubscriptionText(p.refunded === true)}</p>;
  }
  const next = nextChargeText(p.sub);
  const cancelText = cancelScheduledText(p.sub);
  const changeText = scheduledChangeText(p.sub);
  const canCancel = canCancelSubscription({ mode: p.mode, sub: p.sub, canManage: p.canManage });
  const canReactivate = canReactivateSubscription({ sub: p.sub, canManage: p.canManage, now: p.now });
  const canRefund = canRequestRefund({ sub: p.sub, canManage: p.canManage, now: p.now });
  const methodText = paymentMethodText(p.sub);
  const isCard = p.sub?.paymentMethod === "card";
  const canSwitch = canSwitchToCard({ mode: p.mode, sub: p.sub, canManage: p.canManage });
  const canChange = canChangeCard({ mode: p.mode, sub: p.sub, canManage: p.canManage });
  const refused = cardRefusedText(p.sub, { mode: p.mode, trialEndsAt: p.trialEndsAt });
  if (!next && !cancelText && !changeText && !canCancel && !canRefund && !methodText && !refused && !canSwitch) return null;

  return (
    <div className="space-y-2">
      {refused && (
        <div role="alert" className="flex gap-2 rounded-card border border-semantic-error/40 bg-semantic-error/5 p-3 text-sm">
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-error" aria-hidden="true" />
          <div>
            <p className="font-medium text-text-primary">{refused.title}</p>
            <p className="text-text-secondary">{refused.body}</p>
          </div>
        </div>
      )}
      {methodText && (
        <p className="flex items-center gap-2 text-sm text-text-primary">
          {isCard ? <CreditCard size={16} aria-hidden="true" /> : <Receipt size={16} aria-hidden="true" />}
          <span>
            <span className="text-text-muted">Forma de pagamento: </span>
            {methodText}
          </span>
        </p>
      )}
      {(canSwitch || canChange) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {canSwitch && (
            <Button variant="secondary" size="sm" disabled={p.busy} onClick={() => p.onAsk("switch-card")}>
              Passar para cartão automático
            </Button>
          )}
          {canChange && (
            <Button variant="secondary" size="sm" disabled={p.busy} onClick={() => p.onAsk("change-card")}>
              Trocar cartão
            </Button>
          )}
        </div>
      )}
      {next && <p className="text-sm tabular-nums text-text-primary">{next}</p>}

      {cancelText && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm text-text-primary">{cancelText}</p>
          {canReactivate && (
            <Button variant="secondary" size="sm" loading={p.busy} onClick={p.onReactivate}>
              Reativar
            </Button>
          )}
          {canReactivate && isCardSubscription(p.sub) && (
            <p className="w-full text-caption text-text-muted">{reactivateCardText(p.sub?.cancelAt)}</p>
          )}
        </div>
      )}

      {changeText && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm text-text-primary">{changeText}</p>
          {p.canManage && (
            <Button variant="secondary" size="sm" loading={p.busy} onClick={p.onUndoChange}>
              Cancelar mudança agendada
            </Button>
          )}
        </div>
      )}

      {(canCancel || canRefund) && (
        <div className="flex flex-wrap gap-x-4">
          {canRefund && (
            <button type="button" className={linkButton} disabled={p.busy} onClick={() => p.onAsk("refund")}>
              Pedir reembolso
            </button>
          )}
          {canCancel && (
            <button type="button" className={linkButton} disabled={p.busy} onClick={() => p.onAsk("cancel")}>
              Cancelar assinatura
            </button>
          )}
        </div>
      )}

      <ConfirmDialog
        open={p.confirm === "cancel"}
        onClose={p.onCloseConfirm}
        onConfirm={p.onConfirm}
        variant="danger"
        title="Cancelar a assinatura?"
        description={cancelConfirmText(p.sub?.cancelAt, p.sub?.currentPeriodEnd)}
        confirmLabel="Cancelar assinatura"
        cancelLabel="Manter assinatura"
      />
      <ConfirmDialog
        open={p.confirm === "switch-card"}
        onClose={p.onCloseConfirm}
        onConfirm={p.onConfirm}
        title="Passar para cartão automático?"
        description={switchToCardConfirmText(p.sub, p.mode)}
        confirmLabel="Ir para o cartão"
        cancelLabel="Voltar"
      />
      <ConfirmDialog
        open={p.confirm === "change-card"}
        onClose={p.onCloseConfirm}
        onConfirm={p.onConfirm}
        title="Trocar o cartão?"
        description={changeCardConfirmText(p.sub, p.mode)}
        confirmLabel="Ir para o cartão"
        cancelLabel="Voltar"
      />
      <ConfirmDialog
        open={p.confirm === "refund"}
        onClose={p.onCloseConfirm}
        onConfirm={p.onConfirm}
        variant="danger"
        title="Pedir reembolso?"
        description={refundConfirmText(p.refundBreakdown?.totalBrl ?? p.refundAmountBrl)}
        confirmLabel="Pedir reembolso"
        cancelLabel="Voltar"
      >
        {p.refundBreakdown && p.refundBreakdown.lines.length > 0 && (
          <ul aria-label="O que será reembolsado" className="space-y-1 rounded-card border border-border bg-surface-sunken p-3 text-sm tabular-nums">
            {p.refundBreakdown.lines.map((l, i) => (
              <li key={`${i}:${l.label}`} className="flex items-center justify-between gap-3 text-text-secondary">
                <span>{l.label}</span>
                <span>{formatMoney(l.amountBrl)}</span>
              </li>
            ))}
            <li className="flex items-center justify-between gap-3 border-t border-border pt-1 font-semibold text-text-primary">
              <span>Total</span>
              <span>{formatMoney(p.refundBreakdown.totalBrl)}</span>
            </li>
          </ul>
        )}
      </ConfirmDialog>
    </div>
  );
}
