import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { Check } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { Id } from "../../convex/_generated/dataModel";
import { toast } from "sonner";
import { trackAfter } from "@/lib/analytics/after";
import { LOST_REASON_LABELS } from "@/lib/lostReasonLabels";
import { cn } from "@/lib/utils";
import { lostReasonsForSegment, type LostReasonKey } from "../../convex/lib/lostReasons";

interface CloseReasonModalProps {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
  leadId: Id<"leads">;
  stageId: Id<"stages">;
  isWon: boolean;
  currentValue: number;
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
  const [reason, setReason] = useState("");
  const [finalValue, setFinalValue] = useState(currentValue);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const moveLeadToStage = useMutation(api.leads.moveLeadToStage);

  // Lista curta de motivos: só em perda e com REPORTS_V2 ligado na conta. Sem isso a tela é a de sempre.
  const [reasonKey, setReasonKey] = useState<LostReasonKey | null>(null);
  const access = useQuery(api.reports.getAccess, !isWon && organizationId ? { organizationId } : "skip");
  const orgs = useQuery(api.organizations.getUserOrganizations, access?.enabled ? {} : "skip");
  const segment = orgs?.find((org) => org?._id === organizationId)?.onboardingMeta?.industry;
  const reasonOptions = access?.enabled && orgs ? lostReasonsForSegment(segment) : null;
  const chosenKey = reasonOptions && reasonKey ? reasonKey : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate: lost requires a reason
    if (!isWon && !reason.trim() && !chosenKey) {
      toast.error(
        reasonOptions
          ? t`Escolha um motivo ou escreva o que aconteceu`
          : t`Motivo é obrigatório para leads perdidos`
      );
      return;
    }

    setIsSubmitting(true);

    try {
      const moved = moveLeadToStage({
        leadId,
        stageId,
        // Sem complemento, o rótulo escolhido vira o texto: histórico, exportação e Central leem `closedReason`.
        closedReason: reason.trim() || (chosenKey ? LOST_REASON_LABELS[chosenKey] : undefined),
        finalValue,
        ...(chosenKey ? { lossReasonKey: chosenKey } : {}),
      });
      trackAfter(moved, "lead_stage_moved", { via: "close_dialog" });
      await toast.promise(moved, {
        loading: isWon ? t`Fechando como ganho…` : t`Fechando como perdido…`,
        success: isWon ? t`Lead fechado como ganho` : t`Lead fechado como perdido`,
        error: t`Não foi possível fechar o lead.`,
      }).unwrap();

      onClose();
    } catch (error) {
      console.error("Failed to close lead:", error);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    setReason("");
    setReasonKey(null);
    setFinalValue(currentValue);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={handleCancel}
      title={isWon ? t`Fechando como Ganho` : t`Fechando como Perdido`}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {reasonOptions && (
          <fieldset>
            <legend className="mb-2 text-[13px] font-medium text-text-secondary">
              <Trans>Por que não fechou</Trans> <span className="text-semantic-error">*</span>
            </legend>
            <div className="flex flex-wrap gap-2">
              {reasonOptions.map((key) => {
                const selected = reasonKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setReasonKey(selected ? null : key)}
                    className={cn(
                      "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium transition-colors",
                      "focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                      selected
                        ? "border-brand-500 bg-brand-500/10 text-text-primary"
                        : "border-border-strong bg-surface-raised text-text-secondary hover:text-text-primary"
                    )}
                  >
                    {selected && <Check size={16} aria-hidden="true" />}
                    {LOST_REASON_LABELS[key]}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            {reasonOptions ? (
              <Trans>Detalhes (opcional)</Trans>
            ) : (
              <>
                <Trans>Motivo</Trans> {!isWon && <span className="text-semantic-error">*</span>}
              </>
            )}
          </label>
          <input
            type="text"
            aria-label={reasonOptions ? t`Detalhes (opcional)` : undefined}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              reasonOptions
                ? t`Conte o que aconteceu`
                : isWon
                ? t`Motivo da vitória (opcional)`
                : t`Motivo da perda (obrigatório)`
            }
            className="w-full px-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 placeholder:text-text-muted"
            style={{ fontSize: "16px" }}
            required={!isWon && !reasonOptions}
          />
        </div>

        <div>
          <label className="block text-[13px] font-medium text-text-secondary mb-1">
            <Trans>Valor Final</Trans>
          </label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-text-secondary text-sm">
              R$
            </span>
            <input
              type="number"
              value={finalValue}
              onChange={(e) => setFinalValue(Number(e.target.value))}
              min={0}
              step={0.01}
              className="w-full pl-10 pr-3 py-2 bg-surface-raised border border-border-strong text-text-primary rounded-field focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 tabular-nums"
              style={{ fontSize: "16px" }}
            />
          </div>
        </div>

        <div className="flex gap-2 pt-2">
          <Button
            type="button"
            onClick={handleCancel}
            variant="secondary"
            size="md"
            className="flex-1"
            disabled={isSubmitting}
          >
            <Trans>Cancelar</Trans>
          </Button>
          <Button
            type="submit"
            variant={isWon ? "primary" : "danger"}
            size="md"
            className="flex-1"
            disabled={isSubmitting}
          >
            <Trans>Confirmar</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
