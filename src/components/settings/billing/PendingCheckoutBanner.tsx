import { useEffect, useRef, useState } from "react";
import { useAction } from "convex/react";
import { useSearchParams } from "react-router";
import { parseCheckoutReturn, type CheckoutReturn } from "@/lib/checkoutForm";
import { checkoutBannerView, pendingCheckoutState, type SubscriptionInfo } from "@/lib/subscriptionManagement";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { PendingCheckoutBannerView } from "./PendingCheckoutBannerView";
import { track } from "@/lib/analytics";

interface PendingCheckoutBannerProps {
  organizationId: Id<"organizations">;
  sub: SubscriptionInfo | null | undefined;
  now: number;
  mode?: string;
  /** "Tentar de novo": abre o modal do checkout. */
  onRetry: () => void;
}

/**
 * Lê `?checkout=ok|cancelado|expirado` uma vez, chama `confirmCheckout` (só em `ok`), tira o param
 * da URL (replace) e acompanha a assinatura pela query reativa, sem polling.
 */
export function PendingCheckoutBanner({ organizationId, sub, now, mode, onRetry }: PendingCheckoutBannerProps) {
  const [params, setParams] = useSearchParams();
  const confirmCheckout = useAction(api.billing.confirmCheckout);
  const [returned, setReturned] = useState<CheckoutReturn | null>(null);
  const [waitedMs, setWaitedMs] = useState(0);
  const [checking, setChecking] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const handled = useRef(false);
  const raw = params.get("checkout");

  useEffect(() => {
    if (raw === null || handled.current) return;
    handled.current = true;
    const kind = parseCheckoutReturn(raw);
    setReturned(kind);
    if (kind) track("checkout_returned", { outcome: kind });
    setDismissed(false);
    setChecking(kind === "ok");
    const next = new URLSearchParams(params);
    next.delete("checkout");
    setParams(next, { replace: true });
    if (kind === "ok") void confirmCheckout({ organizationId }).catch(() => undefined);
  }, [raw, params, setParams, confirmCheckout, organizationId]);

  const confirming = checking && pendingCheckoutState(sub, now) === "confirming";
  useEffect(() => {
    if (!confirming) return;
    const t = window.setTimeout(() => setWaitedMs(2 * 60_000), 2 * 60_000);
    return () => window.clearTimeout(t);
  }, [confirming, waitedMs]);

  const view = dismissed ? null : checkoutBannerView({ returned, sub, now, waitedMs, checking, mode });
  return (
    <PendingCheckoutBannerView
      view={view}
      onAction={() => {
        if (view?.kind === "slow") {
          setWaitedMs(0);
          void confirmCheckout({ organizationId }).catch(() => undefined);
        } else {
          setDismissed(true);
          onRetry();
        }
      }}
      onDismiss={() => setDismissed(true)}
    />
  );
}
