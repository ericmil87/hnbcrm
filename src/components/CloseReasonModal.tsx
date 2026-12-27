import { t } from "@lingui/core/macro";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { toast } from "sonner";
import { trackAfter } from "@/lib/analytics/after";
import { closeReasonOptions } from "@/lib/closeReasonFormat";
import { CloseReasonModalView, type CloseReasonValues } from "./CloseReasonModalView";

interface CloseReasonModalProps {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
  leadId: Id<"leads">;
  stageId: Id<"stages">;
  isWon: boolean;
  currentValue: number;
}

/**
 * `reports.getAccess` para o modal. Quem pode abri-lo também chama este hook com o modal fechado: a
 * resposta já está em mãos na abertura e a lista de motivos não entra depois do formulário.
 */
export function useCloseReasonAccess(organizationId: Id<"organizations">, skip = false) {
  return useQuery(api.reports.getAccess, skip ? "skip" : { organizationId });
}

export function CloseReasonModal({
  open,
  onClose,
  organizationId,
  leadId,
  stageId,
  isWon,
  currentValue,
}: CloseReasonModalProps) {
  const moveLeadToStage = useMutation(api.leads.moveLeadToStage);

  // Lista curta de motivos: só em perda e com REPORTS_V2 ligado na conta.
  const access = useCloseReasonAccess(organizationId, isWon);
  const orgs = useQuery(api.organizations.getUserOrganizations, access?.enabled ? {} : "skip");

  const handleSubmit = async (values: CloseReasonValues) => {
    try {
      const moved = moveLeadToStage({ leadId, stageId, ...values });
      trackAfter(moved, "lead_stage_moved", { via: "close_dialog" });
      await toast.promise(moved, {
        loading: isWon ? t`Fechando como ganho…` : t`Fechando como perdido…`,
        success: isWon ? t`Lead fechado como ganho` : t`Lead fechado como perdido`,
        error: t`Não foi possível fechar o lead.`,
      }).unwrap();

      onClose();
    } catch (error) {
      console.error("Failed to close lead:", error);
    }
  };

  return (
    <CloseReasonModalView
      open={open}
      isWon={isWon}
      currentValue={currentValue}
      reasonOptions={closeReasonOptions({ isWon, organizationId, access, orgs })}
      onCancel={onClose}
      onSubmit={handleSubmit}
    />
  );
}
