import { Trans } from "@lingui/react/macro";
import { AlertTriangle, CheckCircle2, Clock, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import type { CheckoutBannerView } from "@/lib/subscriptionManagement";

export interface PendingCheckoutBannerViewProps {
  view: CheckoutBannerView | null;
  onAction: () => void;
  onDismiss: () => void;
}

/** Retorno do checkout do cartão: confirmando, cadastrado, não concluído ou expirado. */
export function PendingCheckoutBannerView({ view, onAction, onDismiss }: PendingCheckoutBannerViewProps) {
  if (!view) return null;
  const warn = view.kind === "canceled" || view.kind === "expired";
  const busy = view.kind === "confirming" || view.kind === "slow";
  const waiting = view.kind === "waiting";
  const Icon = view.kind === "linked" ? CheckCircle2 : warn ? AlertTriangle : waiting ? Clock : Loader2;
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-card border p-3 text-sm",
        view.kind === "linked" && "border-semantic-success/40 bg-semantic-success/5",
        warn && "border-semantic-warning/40 bg-semantic-warning/5",
        (busy || waiting) && "border-border bg-surface-sunken",
      )}
    >
      <Icon size={16} aria-hidden="true" className={cn("shrink-0", busy && "text-semantic-info motion-safe:animate-spin")} />
      <p className="min-w-0 flex-1 text-text-primary">{view.text}</p>
      {view.action && (
        <Button variant="secondary" size="sm" onClick={onAction}>
          {view.action}
        </Button>
      )}
      {!busy && !waiting && (
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          <Trans>Fechar</Trans>
        </Button>
      )}
    </div>
  );
}
