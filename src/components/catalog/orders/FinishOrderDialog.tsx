import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { mutationErrorMessage } from "@/lib/errors";

export type FinishAction = "closed" | "discarded";

interface FinishOrderDialogProps {
  orderId: Id<"catalogOrders">;
  /** `null` = fechado. */
  action: FinishAction | null;
  onClose: () => void;
  /** Total já formatado ("R$ 300,00"), mostrado na opção de ganho. */
  totalLabel: string;
  /** O pedido tem lead e ele ainda não está ganho. */
  canMarkWon: boolean;
}

const WON_REASON_TEXT = defineCopy((): Record<string, string> => ({
  no_won_stage: t`O funil do lead não tem etapa de ganho; o lead ficou onde estava.`,
  already_won: t`O lead já estava como ganho.`,
  no_lead: t`O pedido não tem lead.`,
  sem_permissao_lead: t`Você não tem permissão para alterar o lead; ele ficou onde estava.`,
}));

/** Concluir (venda confirmada) ou descartar um pedido; concluir pode marcar o lead como ganho. */
export function FinishOrderDialog({ orderId, action, onClose, totalLabel, canMarkWon }: FinishOrderDialogProps) {
  const finish = useMutation(api.catalogOrders.finishOrder);
  const [markWon, setMarkWon] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (action) setMarkWon(true);
  }, [action]);

  const confirm = async () => {
    if (!action) return;
    setBusy(true);
    try {
      const result = await finish({
        orderId,
        status: action,
        ...(action === "closed" && canMarkWon ? { markLeadWon: markWon } : {}),
      });
      if (action === "discarded") toast.success(t`Pedido descartado`);
      else if (result?.leadWon) toast.success(t`Venda concluída e lead marcado como ganho`);
      else {
        toast.success(t`Venda concluída`);
        const reason = result?.reason ? WON_REASON_TEXT[result.reason] : undefined;
        if (markWon && canMarkWon && reason) toast.info(reason);
      }
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível alterar o pedido.`));
    } finally {
      setBusy(false);
    }
  };

  const closing = action === "closed";
  return (
    <Modal open={action !== null} onClose={onClose} title={closing ? t`Concluir a venda?` : t`Descartar este pedido?`}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-text-secondary">
          {closing
            ? t`O pedido passa a contar como vendido. O histórico fica registrado.`
            : t`O pedido sai da conversa e não conta como venda. O histórico fica registrado.`}
        </p>
        {closing && canMarkWon && (
          <Checkbox
            id={`marcar-ganho-${orderId}`}
            checked={markWon}
            onChange={(e) => setMarkWon(e.target.checked)}
            label={t`Marcar o lead como ganho (${totalLabel})`}
            description={t`Leva o lead para a etapa de ganho do funil, com o total do pedido como valor.`}
          />
        )}
        <div className="flex gap-2 pt-2">
          <Button variant="secondary" onClick={onClose} className="flex-1" disabled={busy}>
            <Trans>Cancelar</Trans>
          </Button>
          <Button variant={closing ? "primary" : "danger"} onClick={() => void confirm()} className="flex-1" loading={busy}>
            {closing ? t`Concluir venda` : t`Descartar`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
