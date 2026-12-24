import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { usePaginatedQuery, useQuery } from "convex/react";
import { BadgePercent, Puzzle, Receipt, ShoppingBag, Sparkles, Users, Wallet } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { FilterChips } from "@/components/ui/FilterChips";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Spinner } from "@/components/ui/Spinner";
import { StatCard } from "@/components/ui/StatCard";
import { useOpenEntityParam } from "@/hooks/useOpenEntityParam";
import { useOrgTimezone } from "@/hooks/useOrgTimezone";
import { usePermissions } from "@/hooks/usePermissions";
import { useRoundedNow } from "@/hooks/useRoundedNow";
import { useSearchParamState } from "@/hooks/useSearchParamState";
import { formatMoney } from "@/lib/format";
import {
  conversionPercent,
  FILTER_LABELS,
  FILTER_OF,
  FILTER_PARAMS,
  filterParam,
  PERIOD_LABELS,
  PERIODS,
  periodParam,
  periodRange,
  type FilterParam,
  type Period,
} from "@/lib/catalogOrders";
import { CatalogOrderDetailSheet } from "./CatalogOrderDetailSheet";
import { OrderRow } from "./OrderRow";

interface CatalogOrdersTabProps {
  organizationId: Id<"organizations">;
  currency: string;
}

const PAGE = 25;

/** Aba Pedidos: quanto o catálogo vendeu, pedidos por situação e o detalhe para separação. */
export function CatalogOrdersTab({ organizationId, currency }: CatalogOrdersTabProps) {
  const { can } = usePermissions(organizationId);
  const canSeeTotals = can("reports", "view");
  const tz = useOrgTimezone(organizationId);
  const now = useRoundedNow(60_000);
  const period = useSearchParamState("periodo", periodParam);
  const filter = useSearchParamState("situacao", filterParam);
  const opened = useOpenEntityParam("pedido");
  const range = periodRange(period.value, now, tz);

  const summary = useQuery(
    api.catalogOrders.getSalesSummary,
    canSeeTotals ? { organizationId, from: range.from, to: range.to, now } : "skip",
  );
  const { results, status, loadMore } = usePaginatedQuery(
    api.catalogOrders.listOrders,
    { organizationId, filter: FILTER_OF[filter.value], from: range.from, to: range.to, now },
    { initialNumItems: PAGE },
  );

  const money = (cents: number) => formatMoney(cents / 100, summary?.currency ?? currency, { fractionDigits: 2 });
  const conversion = summary ? conversionPercent(summary.created, summary.createdSold) : null;
  const created = summary?.created ?? 0;
  const createdSold = summary?.createdSold ?? 0;
  const recommendationUnits = summary?.recommendationUnits ?? 0;
  const pairingUnits = summary?.pairingUnits ?? 0;
  const teamUnits = summary?.teamUnits ?? 0;

  return (
    <div className="space-y-4">
      <SegmentedControl
        ariaLabel={t`Período`}
        value={period.value}
        onValueChange={(value) => period.set(value as Period)}
        options={PERIODS.map((p) => ({ value: p, label: PERIOD_LABELS[p] }))}
      />

      {canSeeTotals && summary && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-4">
            <StatCard
              stacked
              icon={Wallet}
              label={t`Vendas`}
              value={money(summary.soldCents)}
              colorClass="bg-semantic-success/10 text-semantic-success"
            />
            <StatCard
              stacked
              icon={ShoppingBag}
              label={t`Pedidos vendidos`}
              value={String(summary.soldCount)}
              colorClass="bg-brand-500/10 text-brand-500"
            />
            <StatCard
              stacked
              icon={Receipt}
              label={t`Ticket médio`}
              value={summary.soldCount > 0 ? money(summary.averageCents) : "—"}
              colorClass="bg-semantic-info/10 text-semantic-info"
            />
            <StatCard
              stacked
              icon={BadgePercent}
              label={t`Conversão`}
              value={conversion === null ? "—" : `${conversion}%`}
              hint={t`${createdSold} de ${created} montados`}
              colorClass="bg-semantic-warning/10 text-semantic-warning"
            />
          </div>
          {summary.partial && (
            <p className="text-caption text-text-muted"><Trans>Período com muitos pedidos: os números mostram os primeiros 2.000.</Trans></p>
          )}
          {summary.recommendationCents + summary.pairingCents + (summary.teamCents ?? 0) > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 md:gap-4">
              <StatCard
                icon={Sparkles}
                label={t`Vendido por recomendação`}
                value={money(summary.recommendationCents)}
                hint={recommendationUnits === 1 ? t`1 unidade` : t`${recommendationUnits} unidades`}
                colorClass="bg-ai-500/10 text-ai-500"
              />
              <StatCard
                icon={Puzzle}
                label={t`Vendido por combinação`}
                value={money(summary.pairingCents)}
                hint={pairingUnits === 1 ? t`1 unidade` : t`${pairingUnits} unidades`}
                colorClass="bg-brand-500/10 text-brand-500"
              />
              <StatCard
                icon={Users}
                label={t`Vendido por envio da equipe`}
                value={money(summary.teamCents ?? 0)}
                hint={teamUnits === 1 ? t`1 unidade` : t`${teamUnits} unidades`}
                colorClass="bg-semantic-success/10 text-semantic-success"
              />
            </div>
          )}
          {summary.topProducts.length > 0 && (
            <section aria-labelledby="mais-vendidos" className="rounded-card border border-border bg-surface-raised p-4">
              <h3 id="mais-vendidos" className="mb-2 text-sm font-semibold text-text-primary">
                <Trans>O que mais vende</Trans>
              </h3>
              <ol className="space-y-1.5">
                {summary.topProducts.map((product, index) => {
                  const quantity = product.quantity;
                  return (
                  <li key={`${product.code}|${product.variant ?? ""}`} className="flex items-baseline gap-2 text-sm">
                    <span className="w-5 shrink-0 text-text-muted tabular-nums">{index + 1}.</span>
                    <span className="min-w-0 flex-1 truncate text-text-primary" title={product.name}>
                      {product.name}
                      {product.variant && <span className="text-text-secondary"> · {product.variant}</span>}
                    </span>
                    <span className="shrink-0 tabular-nums text-text-secondary"><Trans>{quantity} un.</Trans></span>
                    <span className="w-24 shrink-0 text-right font-medium tabular-nums text-text-primary">{money(product.cents)}</span>
                  </li>
                  );
                })}
              </ol>
            </section>
          )}
        </>
      )}

      <FilterChips
        ariaLabel={t`Situação do pedido`}
        chips={FILTER_PARAMS.map((id) => ({ id, label: FILTER_LABELS[id], pressed: filter.value === id }))}
        onToggle={(id) => filter.set(id as FilterParam)}
      />

      {status === "LoadingFirstPage" ? (
        <div className="flex justify-center py-12">
          <Spinner size="lg" />
        </div>
      ) : results.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title={t`Nenhum pedido neste período`}
          description={t`Os pedidos montados pelo Atendente IA aparecem aqui, com o que foi vendido e o que ficou pelo caminho.`}
          size="sm"
        />
      ) : (
        <div className="space-y-3">
          <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface-raised">
            {results.map((order) => (
              <OrderRow
                key={order.orderId}
                order={order}
                currency={currency}
                now={now}
                timeZone={tz}
                onOpen={(id) => opened.open(id)}
              />
            ))}
          </ul>
          {status === "CanLoadMore" && (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={() => loadMore(PAGE)}>
                <Trans>Carregar mais</Trans>
              </Button>
            </div>
          )}
          {status === "LoadingMore" && (
            <div className="flex justify-center py-2">
              <Spinner />
            </div>
          )}
        </div>
      )}

      <CatalogOrderDetailSheet
        organizationId={organizationId}
        orderId={(opened.id as Id<"catalogOrders"> | null) ?? null}
        onClose={opened.close}
        timeZone={tz}
      />
    </div>
  );
}
