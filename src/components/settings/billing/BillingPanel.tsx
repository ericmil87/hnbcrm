import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { useNow } from "@/hooks/useNow";
import { usePermissions } from "@/hooks/usePermissions";
import { openInvoiceUrl } from "@/lib/checkoutForm";
import {
  monthKeyUtc,
  overageConfirmText,
  overageEligibility,
  parseCapBrl,
  roundNow,
} from "@/lib/billingPanel";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { AttendancesStatement } from "./AttendancesStatement";
import { InvoicesCard } from "./InvoicesCard";
import { PlanCheckout } from "./PlanCheckout";
import { BillingDetailsCard } from "./BillingDetailsCard";
import { SubscriptionManagement } from "./SubscriptionManagement";
import { awaitingCardPayment, firstPaidAmountBrl, methodChangeInFlight } from "@/lib/subscriptionManagement";
import { PendingCheckoutBanner } from "./PendingCheckoutBanner";
import { BillingPanelView } from "./BillingPanelView";
import type { OverageCardViewProps } from "./OverageCard";
import type { UsageSummary } from "./billingTypes";

interface PendingChange {
  enabled: boolean;
  capBrl: number;
}

function errorText(e: unknown, fallback: string): string {
  const data = (e as { data?: unknown } | null)?.data;
  return typeof data === "string" ? data : fallback;
}

function useOverageControl(
  organizationId: Id<"organizations">,
  summary: UsageSummary | undefined,
  mode: UsageSummary["mode"] | undefined,
  canManage: boolean,
): OverageCardViewProps {
  const setOverage = useMutation(api.billing.setOverage);
  const [typed, setTyped] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const enabled = summary?.overage.enabled ?? false;
  const serverCap = summary?.overage.capBrl ?? null;
  const unit = summary?.overage.unitBrlCents ?? null;
  const capInput = typed ?? (serverCap !== null ? String(serverCap) : "");
  const parsed = parseCapBrl(capInput);
  const capDirty = enabled && parsed.ok && parsed.capBrl !== serverCap;

  const ask = (nextEnabled: boolean) => {
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    setPending({ enabled: nextEnabled, capBrl: parsed.capBrl });
  };

  const save = async (change: PendingChange) => {
    setSaving(true);
    try {
      await setOverage({ organizationId, enabled: change.enabled, capBrl: change.capBrl });
      toast.success(change.enabled ? t`Excedente salvo` : t`Excedente desligado`);
      setTyped(null);
    } catch (e) {
      toast.error(errorText(e, t`Não foi possível salvar o excedente.`));
    } finally {
      setSaving(false);
      setPending(null);
    }
  };

  return {
    enabled,
    capBrl: serverCap,
    unitBrlCents: unit,
    eligibility: overageEligibility(mode ?? "trial"),
    canManage,
    capInput,
    capError: error,
    capDirty,
    saving,
    confirmOpen: pending !== null,
    confirmTitle: enabled ? t`Salvar o novo teto?` : t`Ligar o excedente?`,
    confirmText: pending ? overageConfirmText(pending.capBrl, unit) : "",
    parsedCapBrl: parsed.ok ? parsed.capBrl : null,
    onCapInputChange: (v) => {
      setTyped(v);
      setError(null);
    },
    onToggle: (next) => {
      if (next) ask(true);
      else void save({ enabled: false, capBrl: serverCap ?? (parsed.ok ? parsed.capBrl : 1) });
    },
    onSaveCap: () => ask(true),
    onConfirm: () => {
      if (pending) void save(pending);
    },
    onCancelConfirm: () => setPending(null),
  };
}

/** Painel `billing` ("Uso e fatura"): único que assina o resumo de uso e canais/grupos. */
export function BillingPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { can } = usePermissions(organizationId);
  const canView = can("settings", "view");
  const canManage = can("settings", "manage");
  const nowRaw = useNow(true, 15 * 60_000);
  const now = roundNow(nowRaw);
  const month = monthKeyUtc(now);
  const [retryToken, setRetryToken] = useState(0);
  const [addChannelToken, setAddChannelToken] = useState(0);
  const [changeCardToken, setChangeCardToken] = useState(0);
  // `?acao=adicionar-canal` (CTA da tela de números): abre o modal de trocar plano no passo de canais.
  const [params, setParams] = useSearchParams();
  const acao = params.get("acao");
  useEffect(() => {
    if (acao !== "adicionar-canal") return;
    setAddChannelToken((n) => n + 1);
    const next = new URLSearchParams(params);
    next.delete("acao");
    setParams(next, { replace: true });
  }, [acao, params, setParams]);

  const entitlements = useQuery(api.billing.getMyEntitlements, canView ? { organizationId } : "skip");
  const hasPlan = entitlements != null && entitlements.mode !== "legacy";
  const summary = useQuery(api.billing.getUsageSummary, hasPlan ? { organizationId, month, now } : "skip");
  const channelUsage = useQuery(api.billing.getChannelAndGroupUsage, hasPlan ? { organizationId } : "skip");
  const history = useQuery(api.billing.getUsageHistory, hasPlan ? { organizationId } : "skip");

  // Mesma query do cartão "Faturas" (o Convex deduplica): o botão "Abrir fatura" do aviso de pagamento.
  const invoices = useQuery(api.billing.listInvoices, hasPlan ? { organizationId } : "skip");
  const overage = useOverageControl(organizationId, summary, entitlements?.mode, canManage);
  const planAction = entitlements ? (
    <PlanCheckout
      organizationId={organizationId}
      mode={entitlements.mode}
      hasSubscription={entitlements.subscription?.hasSubscription === true}
      planLabel={entitlements.planLabel}
      planId={entitlements.planId}
      currentCycle={entitlements.subscription?.billingCycle === "quarterly" ? null : (entitlements.subscription?.billingCycle ?? null)}
      canceling={entitlements.subscription?.cancelAt != null}
      openRequest={retryToken}
      addChannelRequest={addChannelToken}
      awaitingPayment={awaitingCardPayment(entitlements.mode, entitlements.subscription)}
      fairFlow={entitlements.subscription?.cardAvailable === true}
      onChangeCard={() => setChangeCardToken((n) => n + 1)}
      methodChangePending={methodChangeInFlight(entitlements.subscription, now)}
      paymentMethod={entitlements.subscription?.paymentMethod ?? null}
      priceLock={entitlements.pricing?.priceLock ?? null}
      canManage={canManage}
      now={now}
    />
  ) : null;

  const management = entitlements ? (
    <SubscriptionManagement
      organizationId={organizationId}
      sub={entitlements.subscription}
      mode={entitlements.mode}
      canManage={canManage}
      now={now}
      refundAmountBrl={firstPaidAmountBrl(invoices)}
      trialEndsAt={entitlements.trialEndsAt}
      refunded={invoices?.some((i) => i.status === "refunded") === true}
      changeCardRequest={changeCardToken}
    />
  ) : null;

  return (
    <BillingPanelView
      canView={canView}
      entitlements={entitlements}
      summary={summary}
      channelUsage={channelUsage}
      history={history}
      now={now}
      openInvoiceUrl={openInvoiceUrl(invoices)}
      banner={entitlements ? <PendingCheckoutBanner mode={entitlements.mode} organizationId={organizationId} sub={entitlements.subscription} now={now} onRetry={() => setRetryToken((n) => n + 1)} /> : null}
      management={management}
      billingDetails={canManage && entitlements?.subscription?.hasSubscription === true ? <BillingDetailsCard organizationId={organizationId} /> : null}
      planAction={planAction}
      invoices={<InvoicesCard organizationId={organizationId} />}
      overage={overage}
      statement={<AttendancesStatement organizationId={organizationId} month={month} />}
    />
  );
}
