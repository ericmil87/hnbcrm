import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Minus, Plus } from "lucide-react";
import {
  channelStepperBounds,
  channelsSummaryText,
  cheaperPlanHint,
  clampExtraChannels,
  extraChannelsCostText,
} from "@/lib/channelsPlan";
import type { PlanKey } from "../../../../convex/lib/plans";

export interface ChannelsStepperProps {
  plan: PlanKey;
  extra: number;
  onChange: (extra: number) => void;
  groupsAddon?: boolean;
  disabled?: boolean;
  /** Piso do stepper (ex.: troca de plano não reduz abaixo do que já está em uso). */
  min?: number;
  /** Dica de plano mais barato: só depois que a pessoa mexeu nos canais. */
  showHint?: boolean;
  /** Plano atual da assinatura: nunca é o alvo da dica. */
  excludePlan?: PlanKey;
}

const stepButton =
  "inline-flex h-11 w-11 items-center justify-center rounded-full border border-border bg-surface-raised text-text-primary hover:bg-surface-overlay disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500";

/** Canais (números de WhatsApp, Instagram ou Messenger): do incluído do plano até incluído + máximo de extras. */
export function ChannelsStepper({ plan, extra, onChange, groupsAddon = false, disabled = false, min = 0, showHint = false, excludePlan }: ChannelsStepperProps) {
  const { included, maxExtra } = channelStepperBounds(plan);
  const value = clampExtraChannels(plan, extra);
  const total = included + value;
  const maxTotal = included + maxExtra;
  const hint = showHint ? cheaperPlanHint(plan, value, groupsAddon, excludePlan) : null;
  return (
    <div role="group" aria-labelledby="channels-stepper-label" className="space-y-2">
      <p id="channels-stepper-label" className="text-sm font-medium text-text-secondary">
        <Trans>Canais (números de WhatsApp, Instagram ou Messenger)</Trans>
      </p>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={stepButton}
          aria-label={t`Menos um canal`}
          disabled={disabled || value <= Math.max(0, min)}
          onClick={() => onChange(clampExtraChannels(plan, value - 1))}
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <p className="min-w-[3ch] text-center text-lg font-semibold tabular-nums text-text-primary" role="status" aria-live="polite">
          <span className="sr-only"><Trans>Total de canais:</Trans> </span>
          {total}
        </p>
        <button
          type="button"
          className={stepButton}
          aria-label={t`Mais um canal`}
          disabled={disabled || value >= maxExtra}
          onClick={() => onChange(clampExtraChannels(plan, value + 1))}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
        <p className="text-caption text-text-muted">
          {channelsSummaryText(plan, value)}. {extraChannelsCostText(value)}.
        </p>
      </div>
      {value >= maxExtra && Number.isFinite(maxExtra) && maxExtra < 20 && (
        <p className="text-caption text-text-muted"><Trans>Este plano comporta até {maxTotal} canais. Para mais, escolha um plano maior.</Trans></p>
      )}
      {hint && (
        <p className="rounded-card border border-border bg-surface-sunken p-2 text-caption text-text-secondary">{hint.text}</p>
      )}
    </div>
  );
}
