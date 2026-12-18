import { t } from "@lingui/core/macro";
import type { ReactNode } from "react";
import { Lock, Receipt } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/Skeleton";
import { isBillingPanelVisible } from "@/lib/billingPanel";
import type { ChannelAndGroupUsage, Entitlements, UsageHistory, UsageSummary } from "./billingTypes";
import { CreditsCard, InvoiceEstimateCard, PlanSummaryCard, UsageHistoryCard, UsageMetersCard } from "./BillingCards";
import { OverageCardView, type OverageCardViewProps } from "./OverageCard";

export interface BillingPanelViewProps {
  canView: boolean;
  /** `undefined` = carregando; `null` = não é membro (sem painel). */
  entitlements: Entitlements | null | undefined;
  summary: UsageSummary | undefined;
  channelUsage: ChannelAndGroupUsage | undefined;
  history: UsageHistory | undefined;
  now: number;
  /** Retorno do checkout do cartão (container). */
  banner?: ReactNode;
  /** Gestão da assinatura no cartão do plano (container). */
  management?: ReactNode;
  /** Dados de cobrança (container; só para quem gerencia). */
  billingDetails?: ReactNode;
  /** Link da fatura pendente/vencida mais recente (container). */
  openInvoiceUrl?: string | null;
  /** Botão de assinar/trocar plano (container). */
  planAction: ReactNode;
  /** Cartão de faturas (container). */
  invoices: ReactNode;
  overage: OverageCardViewProps;
  /** Extrato paginado (container). */
  statement: ReactNode;
}

function LoadingCards() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label={t`Carregando uso e fatura`}>
      {[0, 1, 2].map((i) => (
        <Card key={i}>
          <Skeleton className="mb-3 h-5 w-40" />
          <Skeleton className="mb-2 h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </Card>
      ))}
    </div>
  );
}

export function BillingPanelView(p: BillingPanelViewProps) {
  if (!p.canView) {
    return (
      <EmptyState
        icon={Lock}
        title={t`Você não tem acesso a esta página`}
        description={t`Peça a um administrador para ver o plano e o uso.`}
      />
    );
  }
  if (p.entitlements === undefined) return <LoadingCards />;
  if (p.entitlements === null || !isBillingPanelVisible(p.entitlements.mode)) {
    return (
      <EmptyState
        icon={Receipt}
        title={t`Sua conta ainda não tem um plano`}
        description={t`Quando houver um plano contratado, o uso do mês e a fatura aparecem aqui.`}
      />
    );
  }
  // Conta encerrada ou em modo leitura: sem limites do plano nem "Uso do mês" como se estivesse ativo.
  const limitsHidden = p.entitlements.mode === "canceled" || p.entitlements.readOnly === true;
  return (
    <div className="space-y-4">
      {p.banner}
      <PlanSummaryCard entitlements={p.entitlements} now={p.now} action={p.planAction} openInvoiceUrl={p.openInvoiceUrl} management={p.management} channelUsage={p.channelUsage} />
      {p.summary === undefined ? (
        <LoadingCards />
      ) : (
        <>
          {!limitsHidden && (
            <div className="grid gap-4 lg:grid-cols-2">
              <UsageMetersCard summary={p.summary} channelUsage={p.channelUsage} now={p.now} />
              <InvoiceEstimateCard summary={p.summary} planLabel={p.entitlements.planLabel} mode={p.entitlements.mode} />
            </div>
          )}
          {!limitsHidden && <OverageCardView {...p.overage} />}
          {p.billingDetails}
          {p.invoices}
          <CreditsCard summary={p.summary} now={p.now} />
          <UsageHistoryCard history={p.history} />
          {p.statement}
        </>
      )}
    </div>
  );
}
