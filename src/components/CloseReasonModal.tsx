import { t } from "@lingui/core/macro";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { toast } from "sonner";
import { useReportsAccess } from "@/hooks/useReportsAccess";
import { trackAfter } from "@/lib/analytics/after";
import { closeReasonOptions } from "@/lib/closeReasonFormat";
import { CloseReasonModalView, type CloseReasonValues } from "./CloseReasonModalView";

type CloseReasonModalProps = {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
} & (
  | {
      leadId: Id<"leads">;
      stageId: Id<"stages">;
      isWon: boolean;
      currentValue: number;
      bulk?: undefined;
    }
  | {
      /** Lote rumo a uma etapa de perda: um motivo para todos, sem valor final. Quem chama grava. */
      isWon: false;
      bulk: {
        count: number;
        /** `false` = não gravou: o modal fica aberto com o que foi escrito. */
        submit: (reason: Omit<CloseReasonValues, "finalValue">) => Promise<boolean>;
      };
    }
);

export function CloseReasonModal(props: CloseReasonModalProps) {
  const { open, onClose, organizationId, isWon } = props;
  const moveLeadToStage = useMutation(api.leads.moveLeadToStage);

  // Lista curta de motivos: só em perda e com REPORTS_V2 ligado na conta.
  // Quem pode abrir o modal também assina `useReportsAccess` com ele fechado: a resposta já está em
  // mãos na abertura e a lista não entra depois do formulário.
  const access = useReportsAccess(isWon ? null : organizationId);
  const orgs = useQuery(api.organizations.getUserOrganizations, access?.enabled ? {} : "skip");

  const handleSubmit = async (values: CloseReasonValues) => {
    if (props.bulk) {
      const { finalValue: _, ...reason } = values;
      if (await props.bulk.submit(reason)) onClose();
      return;
    }
    try {
      const moved = moveLeadToStage({ leadId: props.leadId, stageId: props.stageId, ...values });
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
      currentValue={props.bulk ? 0 : props.currentValue}
      bulkCount={props.bulk?.count}
      reasonOptions={closeReasonOptions({ isWon, organizationId, access, orgs })}
      onCancel={onClose}
      onSubmit={handleSubmit}
    />
  );
}
