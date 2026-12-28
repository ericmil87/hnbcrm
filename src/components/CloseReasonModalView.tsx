import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useId, useState } from "react";
import { Check } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { toast } from "sonner";
import { LOST_REASON_LABELS } from "@/lib/lostReasonLabels";
import { cn } from "@/lib/utils";
import type { LostReasonKey } from "../../convex/lib/lostReasons";

export interface CloseReasonValues {
  closedReason: string | undefined;
  finalValue: number;
  lossReasonKey?: LostReasonKey;
}

interface CloseReasonModalViewProps {
  open: boolean;
  isWon: boolean;
  currentValue: number;
  /** Fechamento em lote: quantos leads recebem o mesmo motivo. Sem campo de valor final. */
  bulkCount?: number;
  /** Lista de motivos; nula = o formulário de sempre (também enquanto o acesso carrega). */
  reasonOptions: readonly LostReasonKey[] | null;
  onCancel: () => void;
  onSubmit: (values: CloseReasonValues) => Promise<void>;
}

export function CloseReasonModalView({
  open,
  isWon,
  currentValue,
  bulkCount,
  reasonOptions,
  onCancel,
  onSubmit,
}: CloseReasonModalViewProps) {
  const [reason, setReason] = useState("");
  const [finalValue, setFinalValue] = useState(currentValue);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [reasonKey, setReasonKey] = useState<LostReasonKey | null>(null);
  const hintId = useId();

  const chosenKey = reasonOptions && reasonKey ? reasonKey : null;
  // Com a lista: um motivo tocado OU um texto.
  const missingReason = !!reasonOptions && !chosenKey && !reason.trim();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (missingReason) return;
    // Validate: lost requires a reason
    if (!isWon && !reason.trim() && !chosenKey) {
      toast.error(t`Motivo é obrigatório para leads perdidos`);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        closedReason: reason.trim() || undefined,
        finalValue,
        ...(chosenKey ? { lossReasonKey: chosenKey } : {}),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    setReason("");
    setReasonKey(null);
    setFinalValue(currentValue);
    onCancel();
  };

  return (
    <Modal
      open={open}
      onClose={handleCancel}
      title={isWon ? t`Fechando como Ganho` : t`Fechando como Perdido`}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {bulkCount !== undefined && (
          <p className="text-sm text-text-secondary tabular-nums">
            {bulkCount === 1 ? (
              <Trans>O motivo vale para {bulkCount} lead selecionado.</Trans>
            ) : (
              <Trans>O mesmo motivo vale para os {bulkCount} leads selecionados.</Trans>
            )}
          </p>
        )}

        {reasonOptions && (
          <fieldset aria-describedby={hintId}>
            <legend className="mb-2 text-[13px] font-medium text-text-secondary">
              <Trans>Por que não fechou</Trans>
            </legend>
            <p id={hintId} className="mb-2 text-caption text-text-muted">
              <Trans>Escolha um motivo ou escreva o que aconteceu</Trans>
            </p>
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

        {bulkCount === undefined && (
          <div>
            <label className="block text-[13px] font-medium text-text-secondary mb-1">
              <Trans>Valor Final</Trans>
            </label>
            <div className="relative">
              {/* eslint-disable-next-line lingui/no-unlocalized-strings -- símbolo de moeda */}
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
        )}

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
            disabled={isSubmitting || missingReason}
          >
            <Trans>Confirmar</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}
