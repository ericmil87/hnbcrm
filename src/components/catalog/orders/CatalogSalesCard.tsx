import type { FunctionReturnType } from "convex/server";
import { t } from "@lingui/core/macro";
import { cardCopy } from "@/components/cards/cardCopy";
import { useCardData, useCardQuery } from "@/components/cards/CardDataProvider";
import { CardFrame } from "@/components/cards/CardFrame";
import type { CardProps, CardStatus } from "@/components/cards/registry";
import { StatNumber } from "@/components/ui/charts";
import { useOrgTimezoneOrNull } from "@/hooks/useOrgTimezone";
import { periodRange } from "@/lib/catalogOrders";
import { formatCount, formatMoney } from "@/lib/format";
import { TAB_ROUTES } from "@/lib/routes";
import { api } from "../../../../convex/_generated/api";
import type { ResolvedLabels } from "../../../../convex/lib/orgLabels";

type SalesSummary = NonNullable<FunctionReturnType<typeof api.catalogOrders.getSalesSummary>>;

/** Os vendidos deste mês na aba Pedidos (o mês é o período padrão dela). */
const SOLD_THIS_MONTH = `${TAB_ROUTES.catalog}?aba=pedidos&situacao=vendidos`;

/** Cartão do Painel em três camadas: quanto o catálogo vendeu no mês. Só com o módulo e a extensão Loja (`widgetCatalog`). */
export function CatalogSalesCard({ organizationId, labels }: CardProps) {
  const { now } = useCardData();
  const timeZone = useOrgTimezoneOrNull(organizationId);
  const result = useCardQuery(api.catalogOrders.getSalesSummary, timeZone ? { organizationId, ...periodRange("mes", now, timeZone), now } : "skip");
  return (
    <CatalogSalesView
      status={result.data === null ? "forbidden" : result.status}
      data={result.data ?? undefined}
      labels={labels}
      onRetry={result.retry}
    />
  );
}

export interface CatalogSalesViewProps {
  status: CardStatus;
  data?: Pick<SalesSummary, "currency" | "soldCents" | "soldCount" | "partial">;
  labels: ResolvedLabels;
  onRetry?: () => void;
}

export function CatalogSalesView({ status, data, labels, onRetry }: CatalogSalesViewProps) {
  const count = formatCount(data?.soldCount ?? 0);
  return (
    <CardFrame
      {...cardCopy("catalog_sales", labels)}
      subtitle={t`Este mês`}
      status={status === "ready" && data?.soldCount === 0 ? "empty" : status}
      emptyText={t`Nenhum pedido do catálogo fechado este mês.`}
      truncated={data?.partial}
      truncatedText={t`Há mais pedidos do que dá para contar de uma vez: os números contam só uma parte.`}
      onRetry={onRetry}
      listHref={SOLD_THIS_MONTH}
    >
      {data && (
        <StatNumber
          value={formatMoney(data.soldCents / 100, data.currency, { fractionDigits: 2 })}
          comparison={data.soldCount === 1 ? t`1 pedido fechado` : t`${count} pedidos fechados`}
        />
      )}
    </CardFrame>
  );
}
