import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { useAction } from "convex/react";
import { toast } from "sonner";
import { mutationErrorMessage } from "@/lib/errors";
import { canChangeCard, discardedChangeText, reactivatedText, type RefundBreakdown, type SubscriptionInfo } from "@/lib/subscriptionManagement";
import type { PlanKey } from "../../../../convex/lib/plans";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { goToCheckout } from "./goToCheckout";
import { SubscriptionManagementView, type ManagementConfirm } from "./SubscriptionManagementView";

interface SubscriptionManagementProps {
  organizationId: Id<"organizations">;
  sub: SubscriptionInfo | null | undefined;
  mode: string;
  canManage: boolean;
  now: number;
  /** Valor da 1ª fatura paga (texto do reembolso). */
  refundAmountBrl: number | null;
  trialEndsAt?: number;
  refunded?: boolean;
  /** Total e lista do reembolso quando o servidor os devolve. */
  refundBreakdown?: RefundBreakdown | null;
  /** Muda quando alguém pede "Trocar cartão" fora daqui (recusa na troca de plano): abre a confirmação. */
  changeCardRequest?: number;
}

/** Cancelar, reativar, desfazer troca agendada e pedir reembolso (actions do servidor). */
export function SubscriptionManagement({ organizationId, sub, mode, canManage, now, refundAmountBrl, trialEndsAt, refunded, refundBreakdown, changeCardRequest = 0 }: SubscriptionManagementProps) {
  const cancelSubscription = useAction(api.billing.cancelSubscription);
  const reactivateSubscription = useAction(api.billing.reactivateSubscription);
  const cancelScheduledChange = useAction(api.billing.cancelScheduledChange);
  const requestRefund = useAction(api.billing.requestRefund);
  const startSwitch = useAction(api.billing.startPaymentMethodSwitch);
  const [confirm, setConfirm] = useState<ManagementConfirm>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (changeCardRequest > 0 && canChangeCard({ mode, sub, canManage })) setConfirm("change-card");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeCardRequest]);

  const run = async (work: () => Promise<unknown>, done: string | ((out: unknown) => string), fallback: string) => {
    setBusy(true);
    try {
      const out = await work();
      const url = (out as { checkoutUrl?: string } | null | undefined)?.checkoutUrl;
      // Cartão: o servidor devolve a página segura do Asaas (reativar, passar para cartão, trocar cartão).
      if (url !== undefined) {
        if (!goToCheckout(url)) throw new Error("unsafe checkout url");
        return;
      }
      toast.success(typeof done === "function" ? done(out) : done);
    } catch (e) {
      toast.error(mutationErrorMessage(e, fallback));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  return (
    <SubscriptionManagementView
      sub={sub}
      mode={mode}
      canManage={canManage}
      now={now}
      refundAmountBrl={refundAmountBrl}
      refundBreakdown={refundBreakdown ?? sub?.refundBreakdown ?? null}
      trialEndsAt={trialEndsAt}
      refunded={refunded}
      busy={busy}
      confirm={confirm}
      onAsk={setConfirm}
      onCloseConfirm={() => setConfirm(null)}
      onConfirm={() => {
        if (confirm === "cancel") {
          void run(
            () => cancelSubscription({ organizationId }),
            (out) => {
              const d = (out as { discardedScheduledChange?: { plan: PlanKey; effectiveAt: number; extraChannels?: number } } | null)?.discardedScheduledChange;
              const trocaDescartada = d ? discardedChangeText(d) : "";
              return d ? t`Cancelamento agendado. ${trocaDescartada}` : t`Cancelamento agendado`;
            },
            t`Não foi possível cancelar a assinatura.`,
          );
        } else if (confirm === "switch-card" || confirm === "change-card") {
          void run(() => startSwitch({ organizationId, to: "card" }), "", t`Não foi possível abrir a página do cartão. Tente de novo.`);
        } else if (confirm === "refund") {
          void run(() => requestRefund({ organizationId }), t`Reembolso solicitado`, t`Não foi possível pedir o reembolso.`);
        }
      }}
      onReactivate={() =>
        void run(() => reactivateSubscription({ organizationId }), () => reactivatedText(sub?.cancelAt ?? sub?.nextChargeAt), t`Não foi possível reativar a assinatura.`)
      }
      onUndoChange={() =>
        void run(() => cancelScheduledChange({ organizationId }), t`Troca desfeita`, t`Não foi possível desfazer a troca.`)
      }
    />
  );
}
